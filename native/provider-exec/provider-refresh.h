#ifndef ORCA_PROVIDER_REFRESH_H
#define ORCA_PROVIDER_REFRESH_H
#include <errno.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

enum { REFRESH_BUDGET_MS = 1000, REFRESH_POLL_MS = 100, BRIEF_SIGTERM_GRACE_MS = 1000 };
#define REFRESH_STALE_NS (60LL * 1000000000LL)
enum refresh_action { REFRESH_ACT_NONE, REFRESH_ACT_STDIN_END, REFRESH_ACT_TERM, REFRESH_ACT_TERM_BRIEF, REFRESH_ACT_REAP };

struct refresh_state {
    int enabled, probe_active, permanently_stopped, wake_read_fd, wake_write_fd, pending_stdin_eof;
    const char *lock_path;
    long long remaining_ns, probe_start_ns, probe_deadline_ns;
    uint8_t generation;
    enum refresh_action pending_action;
};
struct refresh_probe_req { const char *path; int wake_write_fd; long long deadline_ns; uint8_t generation; };

static void refresh_init(struct refresh_state *r, const char *lock_path) {
    memset(r, 0, sizeof *r);
    r->wake_read_fd = r->wake_write_fd = -1;
    if (lock_path) { r->enabled = 1; r->lock_path = lock_path; r->remaining_ns = (long long)REFRESH_BUDGET_MS * 1000000LL; }
}

static int refresh_lock_is_fresh(const char *path) {
    struct stat st;
    struct timespec rt;
    if (lstat(path, &st) != 0 || (!S_ISDIR(st.st_mode) && !S_ISREG(st.st_mode)) || clock_gettime(CLOCK_REALTIME, &rt) != 0)
        return 0;
#if defined(__APPLE__)
    struct timespec mt = st.st_mtimespec;
#else
    struct timespec mt = st.st_mtim;
#endif
    long long sec_diff = (long long)rt.tv_sec - (long long)mt.tv_sec;
    return sec_diff > 60 ? 0 : sec_diff < 0 ? 1 : sec_diff * 1000000000LL + ((long long)rt.tv_nsec - (long long)mt.tv_nsec) < REFRESH_STALE_NS;
}

static long long refresh_now_ns(void) {
    struct timespec now;
    return clock_gettime(CLOCK_MONOTONIC, &now) == 0 ? (long long)now.tv_sec * 1000000000LL + now.tv_nsec : -1;
}

static void *refresh_probe_thread(void *arg) {
    struct refresh_probe_req *req = arg;
    for (;;) {
        long long now = refresh_now_ns();
        if (now < 0 || now >= req->deadline_ns || !refresh_lock_is_fresh(req->path)) break;
        now = refresh_now_ns();
        long long left = now < 0 ? 0 : req->deadline_ns - now;
        if (left <= 0) break;
        long long sleep_ns = (long long)REFRESH_POLL_MS * 1000000LL;
        if (sleep_ns > left) sleep_ns = left;
        struct timespec ts = {(time_t)(sleep_ns / 1000000000LL), (long)(sleep_ns % 1000000000LL)};
        while (nanosleep(&ts, &ts) < 0 && errno == EINTR) {}
    }
    uint8_t gen = req->generation;
    int fd = req->wake_write_fd;
    free(req);
    if (write(fd, &gen, sizeof gen) < 0) {}
    return NULL;
}

static int refresh_start_probe(struct refresh_state *r, long long now_ns) {
    if (r->wake_read_fd < 0) {
        int fds[2];
        if (pipe(fds) != 0) return -1;
        if (set_cloexec(fds[0], 1) || set_cloexec(fds[1], 1) || set_nonblock(fds[0]) || set_nonblock(fds[1])) {
            close(fds[0]); close(fds[1]); return -1;
        }
        r->wake_read_fd = fds[0]; r->wake_write_fd = fds[1];
    }
    struct refresh_probe_req *req = malloc(sizeof *req);
    if (!req) return -1;
    r->generation = (uint8_t)(r->generation == 255 ? 1 : r->generation + 1);
    r->probe_start_ns = now_ns; r->probe_deadline_ns = now_ns + r->remaining_ns;
    *req = (struct refresh_probe_req){r->lock_path, r->wake_write_fd, r->probe_deadline_ns, r->generation};
    pthread_attr_t attr;
    pthread_t tid;
    int ok = !pthread_attr_init(&attr) && !pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED) &&
             !pthread_create(&tid, &attr, refresh_probe_thread, req);
    pthread_attr_destroy(&attr);
    if (!ok) { free(req); return -1; }
    r->probe_active = 1; return 0;
}

static int refresh_drain_wake(struct refresh_state *r) {
    int matched = 0;
    uint8_t buf[64];
    for (;;) {
        ssize_t got = read(r->wake_read_fd, buf, sizeof buf);
        if (got > 0) { for (ssize_t i = 0; i < got; i++) matched |= r->probe_active && buf[i] == r->generation; }
        else if (!(got < 0 && errno == EINTR)) break;
    }
    return matched;
}

static void refresh_finish_probe(struct refresh_state *r, long long now_ns, int timed_out) {
    if (timed_out) { r->remaining_ns = 0; r->permanently_stopped = 1; }
    else {
        long long el = now_ns > r->probe_start_ns ? now_ns - r->probe_start_ns : 0;
        r->remaining_ns = el >= r->remaining_ns ? 0 : r->remaining_ns - el;
    }
    r->probe_active = 0;
}

static void refresh_cancel_permanent(struct refresh_state *r) {
    r->probe_active = r->pending_stdin_eof = 0; r->remaining_ns = 0;
    r->permanently_stopped = 1; r->pending_action = REFRESH_ACT_NONE;
}
#endif
