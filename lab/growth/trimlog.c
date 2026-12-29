#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
/* Logs every malloc_trim: pid, kind, begin, end (ms since 1970), resident MB before and after.
   With TRIM_FIFO the server also trims when a 't' is written there; an 's' only logs the moment. */
static double now(void) { struct timespec t; clock_gettime(CLOCK_REALTIME, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static double rss(void) {
  char b[128]; long a = 0, r = 0; int fd = open("/proc/self/statm", O_RDONLY); if (fd < 0) return 0;
  ssize_t n = read(fd, b, sizeof b - 1); close(fd); if (n <= 0) return 0; b[n] = 0; sscanf(b, "%ld %ld", &a, &r);
  return r * (double)sysconf(_SC_PAGESIZE) / 1048576;
}
static void note(const char *kind, double from, double to, double before, double after) {
  char line[160]; int n = snprintf(line, sizeof line, "%d %s %.3f %.3f %.1f %.1f\n", getpid(), kind, from, to, before, after);
  const char *f = getenv("TRIM_LOG"); int fd = f ? open(f, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0600) : -1;
  if (fd >= 0) { if (write(fd, line, n) < 0) {} close(fd); }
}
static int trim(size_t pad, const char *kind) {
  static int (*real)(size_t); if (!real) real = dlsym(RTLD_NEXT, "malloc_trim");
  double b = rss(), from = now(); int r = real(pad); double to = now(); note(kind, from, to, b, rss()); return r;
}
int malloc_trim(size_t pad) { return trim(pad, "own"); }
static void *serve(void *path) {
  int fd = open(path, O_RDWR | O_CLOEXEC); char c;
  while (fd >= 0 && read(fd, &c, 1) == 1) { if (c == 't') trim(0, "asked"); else { double t = now(); note("sham", t, t, 0, 0); } }
  return 0;
}
__attribute__((constructor)) static void begin(void) {
  char *path = getenv("TRIM_FIFO"), b[8192]; if (!path) return;
  int fd = open("/proc/self/cmdline", O_RDONLY); ssize_t n = fd < 0 ? 0 : read(fd, b, sizeof b); if (fd >= 0) close(fd);
  if (n <= 0 || !memmem(b, n, "orcad.js", 8)) return;
  pthread_t t; pthread_create(&t, 0, serve, strdup(path)); pthread_detach(t);
}
