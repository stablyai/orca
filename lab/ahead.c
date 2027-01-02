// ahead.c: prototype starter. Env AHEAD_PROG: program; AHEAD_MODE: none | ask (readahead, returns when queued) | read (waits for the data);
// AHEAD_RANGES: file of "start end" lines, or empty for the whole file; AHEAD_KB: piece; AHEAD_LOG: gets its own time in microseconds. Then it becomes the program.
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
static char buf[1 << 20];
static void part(int fd, off_t a, off_t b, size_t piece, int ask) {
  while (a < b) {
    size_t n = b - a < (off_t)piece ? (size_t)(b - a) : piece;
    if (ask) { if (readahead(fd, a, n)) return; a += n; }
    else { ssize_t r = pread(fd, buf, n < sizeof buf ? n : sizeof buf, a); if (r <= 0) return; a += r; }
  }
}
int main(int c, char **v) {
  struct timespec s, e; clock_gettime(CLOCK_MONOTONIC, &s);
  const char *p = getenv("AHEAD_PROG"), *m = getenv("AHEAD_MODE"), *r = getenv("AHEAD_RANGES"), *l = getenv("AHEAD_LOG");
  size_t piece = atoi(getenv("AHEAD_KB")) * 1024;
  if (strcmp(m, "none")) {
    int fd = open(p, O_RDONLY | O_CLOEXEC); struct stat st; fstat(fd, &st);
    if (r && *r) { FILE *f = fopen(r, "r"); long long a, b; while (f && fscanf(f, "%lld %lld", &a, &b) == 2) part(fd, a, b, piece, m[0] == 'a'); if (f) fclose(f); }
    else part(fd, 0, st.st_size, piece, m[0] == 'a');
    close(fd);
  }
  clock_gettime(CLOCK_MONOTONIC, &e);
  FILE *f = fopen(l, "w"); if (f) { fprintf(f, "%ld\n", (e.tv_sec - s.tv_sec) * 1000000 + (e.tv_nsec - s.tv_nsec) / 1000); fclose(f); }
  v[0] = (char *)p; execv(p, v); return 127;
}
