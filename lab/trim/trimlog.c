#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>
/* Records when every malloc_trim call begins and ends, in ms since 1970. */
static double now(void) { struct timespec t; clock_gettime(CLOCK_REALTIME, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
int malloc_trim(size_t pad) {
  int (*real)(size_t) = dlsym(RTLD_NEXT, "malloc_trim");
  double from = now(); int r = real(pad); double to = now();
  char line[128]; int n = snprintf(line, sizeof line, "%d %.2f %.2f\n", getpid(), from, to);
  const char *f = getenv("TRIM_LOG"); int fd = f ? open(f, O_WRONLY | O_CREAT | O_APPEND, 0600) : -1;
  if (fd >= 0) { if (write(fd, line, n) < 0) {} close(fd); }
  return r;
}
