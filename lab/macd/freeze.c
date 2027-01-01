// freeze <executable>: prints "ready" after its first look, then stops the first process that runs exactly this file and prints "frozen <pid> <ms after its start>".
#include <libproc.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/time.h>
#include <unistd.h>
int main(int c, char **v) {
  static pid_t l[8192];
  if (c < 2) return 2;
  for (int first = 1;; first = 0) {
    int n = proc_listallpids(l, sizeof l);
    for (int i = 0; i < n; i++) {
      char path[PROC_PIDPATHINFO_MAXSIZE] = {0};
      if (l[i] <= 1 || proc_pidpath(l[i], path, sizeof path) <= 0 || strcmp(path, v[1])) continue;
      if (kill(l[i], SIGSTOP)) continue;
      struct proc_bsdinfo b = {0}; struct timeval t; gettimeofday(&t, 0);
      proc_pidinfo(l[i], PROC_PIDTBSDINFO, 0, &b, sizeof b);
      printf("frozen %d %.0f\n", l[i], (t.tv_sec - (double)b.pbi_start_tvsec) * 1e3 + (t.tv_usec - (double)b.pbi_start_tvusec) / 1e3);
      return 0;
    }
    if (first) { puts("ready"); fflush(stdout); }
    usleep(300);
  }
}
