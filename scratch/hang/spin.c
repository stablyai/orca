// One extra thread in the real server. It sleeps in a futex like an idle thread; when woken it really runs for so many ms.
#define _GNU_SOURCE
#include <fcntl.h>
#include <linux/futex.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>
struct word { volatile uint32_t turn, ms; volatile int32_t pid, tid; volatile double began, ended; };
static double now(clockid_t c) { struct timespec t; clock_gettime(c, &t); return t.tv_sec + t.tv_nsec / 1e9; }
static void *body(void *at) {
  struct word *w = at;
  w->pid = getpid(); w->tid = (int)syscall(SYS_gettid);
  for (uint32_t last = 0;;) {
    while (w->turn == last) syscall(SYS_futex, &w->turn, FUTEX_WAIT, last, NULL, NULL, 0);
    last = w->turn;
    w->began = now(CLOCK_REALTIME);
    for (double end = now(CLOCK_MONOTONIC) + w->ms / 1e3; now(CLOCK_MONOTONIC) < end;) {}
    w->ended = now(CLOCK_REALTIME);
  }
  return NULL;
}
__attribute__((constructor)) static void begin(void) {
  char exe[4096]; ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
  const char *path = getenv("PROBE_SPIN");
  if (n <= 0 || !path) return;
  exe[n] = 0;
  // Only the program in the server's own slot, not the shells before it.
  if (!strstr(exe, "/.orca-remote/")) return;
  int fd = open(path, O_RDWR);
  void *at = fd < 0 ? MAP_FAILED : mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  unsetenv("LD_PRELOAD"); unsetenv("PROBE_SPIN");
  if (at == MAP_FAILED) return;
  sigset_t all, old; sigfillset(&all); pthread_sigmask(SIG_SETMASK, &all, &old);
  pthread_t t; pthread_create(&t, NULL, body, at); pthread_detach(t);
  pthread_sigmask(SIG_SETMASK, &old, NULL);
}
