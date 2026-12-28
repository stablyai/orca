// hold <ms held> <ms before the hold> <log>: times every `launchctl bootstrap` of a terminal daemon; with a hold it is stopped that long.
#include <libproc.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/sysctl.h>
#include <sys/time.h>
#include <unistd.h>
static double now(void) { struct timeval t; gettimeofday(&t, 0); return t.tv_sec * 1e3 + t.tv_usec / 1e3; }
static int ours(pid_t p) {
  char path[PROC_PIDPATHINFO_MAXSIZE] = {0};
  if (proc_pidpath(p, path, sizeof path) <= 0 || strcmp(path, "/bin/launchctl")) return 0;
  static char a[1 << 20]; size_t n = sizeof a; int m[3] = {CTL_KERN, KERN_PROCARGS2, p};
  if (sysctl(m, 3, a, &n, 0, 0)) return 0;
  for (size_t i = 0; i < n; i++) if (!a[i]) a[i] = ' ';
  a[n < sizeof a ? n : sizeof a - 1] = 0;
  return strstr(a, " bootstrap gui/") && strstr(a, "/launch-");
}
int main(int c, char **v) {
  int hold = atoi(v[1]), before = atoi(v[2]); FILE *f = fopen(v[3], "a"); static pid_t l[8192]; pid_t last = 0;
  for (;;) {
    int n = proc_listallpids(l, sizeof l);
    for (int i = 0; i < n; i++) {
      if (l[i] == last || l[i] < 100 || !ours(l[i])) continue;
      pid_t p = last = l[i]; double t = now();
      if (hold) { usleep(before * 1000); int r = kill(p, SIGSTOP); fprintf(f, "%.0f held %d %s\n", now(), p, r ? "TOO LATE" : "ok"); fflush(f);
        while (now() - t < hold && !kill(p, 0)) usleep(20000);
        kill(p, SIGCONT); }
      while (!kill(p, 0)) usleep(1000);
      fprintf(f, "%.0f bootstrap %d took %.0f ms\n", now(), p, now() - t); fflush(f);
    }
    usleep(300);
  }
}
