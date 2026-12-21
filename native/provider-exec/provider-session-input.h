#ifndef ORCA_PROVIDER_SESSION_INPUT_H
#define ORCA_PROVIDER_SESSION_INPUT_H
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stddef.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

enum { SESSION_INPUT_BUF_SIZE = 16384 };

struct session_input_relay {
    int enabled, in_fd, out_fd, in_eof, eof_requested, eof_sent, eof_reported;
    size_t offset, length;
    char buf[SESSION_INPUT_BUF_SIZE];
};

static int set_nonblock(int fd) {
    int flags = fcntl(fd, F_GETFL);
    return flags < 0 ? -1 : fcntl(fd, F_SETFL, flags | O_NONBLOCK);
}

static int session_input_create_pair(int sv[2]) {
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) != 0) return -1;
    if (set_cloexec(sv[0], 1) == 0 && set_cloexec(sv[1], 1) == 0) return 0;
    close(sv[0]); close(sv[1]); return -1;
}

static int session_input_init(struct session_input_relay *r, int in_fd, int out_fd) {
    memset(r, 0, sizeof *r);
    r->in_fd = r->out_fd = -1;
    if (in_fd < 0 || out_fd < 0) return 0;
    if (set_nonblock(in_fd) != 0 || set_nonblock(out_fd) != 0) return -1;
    r->enabled = 1; r->in_fd = in_fd; r->out_fd = out_fd; return 0;
}

static void session_input_compact(struct session_input_relay *r) {
    if (r->length == 0) r->offset = 0;
    else if (r->offset > 0 && r->offset + r->length == SESSION_INPUT_BUF_SIZE) {
        memmove(r->buf, r->buf + r->offset, r->length); r->offset = 0;
    }
}

static void session_input_prepare_poll(struct session_input_relay *r, struct pollfd *in_p, struct pollfd *out_p) {
    *in_p = (struct pollfd){.fd = -1, .events = 0};
    *out_p = (struct pollfd){.fd = -1, .events = 0};
    if (!r->enabled) return;
    session_input_compact(r);
    if (r->in_fd >= 0 && !r->in_eof && !r->eof_requested && r->offset + r->length < SESSION_INPUT_BUF_SIZE)
        *in_p = (struct pollfd){.fd = r->in_fd, .events = POLLIN};
    // Keep out_fd at -1 when empty so an early reader close cannot spin on POLLHUP.
    if (r->out_fd >= 0 && r->length > 0) *out_p = (struct pollfd){.fd = r->out_fd, .events = POLLOUT};
}

static void session_input_release_eof(struct session_input_relay *r) {
    if (!r->enabled) return;
    r->eof_requested = 1;
    if (r->in_fd >= 0 && !r->in_eof) {
        for (;;) {
            session_input_compact(r);
            size_t avail = SESSION_INPUT_BUF_SIZE - (r->offset + r->length);
            ssize_t got = avail > 0 ? read(r->in_fd, r->buf + r->offset + r->length, avail) : 0;
            if (got > 0) r->length += (size_t)got;
            else if (!(got < 0 && errno == EINTR)) break;
        }
        close(r->in_fd); r->in_fd = -1; r->in_eof = 1;
    }
    if (r->length == 0 && r->out_fd >= 0 && !r->eof_sent) { (void)shutdown(r->out_fd, SHUT_WR); r->eof_sent = 1; }
}

static void session_input_step_write(struct session_input_relay *r, short revents) {
    if (!r->enabled || r->out_fd < 0 || r->length == 0 || !(revents & (POLLOUT | POLLHUP | POLLERR))) return;
    ssize_t put = write(r->out_fd, r->buf + r->offset, r->length);
    if (put > 0) {
        r->offset += (size_t)put; r->length -= (size_t)put;
        if (r->length == 0) {
            r->offset = 0;
            if (r->eof_requested && !r->eof_sent) { (void)shutdown(r->out_fd, SHUT_WR); r->eof_sent = 1; }
        }
        return;
    }
    if (put < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) return;
    // Reader closed stdin (EPIPE): close both ends without triggering app-initiated stdin-end.
    close(r->out_fd); r->out_fd = -1; r->offset = r->length = 0; r->eof_sent = r->eof_reported = 1;
    if (r->in_fd >= 0) { close(r->in_fd); r->in_fd = -1; r->in_eof = 1; }
}

// Declares fd 7 EOF only after read() returns 0 or error, never on POLLHUP with unread bytes.
static int session_input_step_read(struct session_input_relay *r, short revents) {
    if (!r->enabled || r->in_fd < 0 || r->in_eof || r->eof_requested || !(revents & (POLLIN | POLLHUP | POLLERR)))
        return 0;
    session_input_compact(r);
    size_t avail = SESSION_INPUT_BUF_SIZE - (r->offset + r->length);
    ssize_t got = avail > 0 ? read(r->in_fd, r->buf + r->offset + r->length, avail) : -1;
    if (got > 0) { r->length += (size_t)got; return 0; }
    if (avail == 0 || (got < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK))) return 0;
    r->in_eof = 1; close(r->in_fd); r->in_fd = -1;
    return r->eof_reported ? 0 : (r->eof_reported = 1);
}
#endif
