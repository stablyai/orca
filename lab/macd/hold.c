// hold <ms held> <ms before the hold> <log> [1 = first only] [ms until the same job is bootstrapped after all]: times every `launchctl bootstrap` of a terminal daemon; with a hold it is stopped that long.
#include <libproc.h>
#include <string.h>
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
/** Bootstraps a copy of the same job later, as a launchd that was only slow would. */
static void after(pid_t p, int ms, FILE *f) {
  static char a[1 << 20]; size_t n = sizeof a; int m[3] = {CTL_KERN, KERN_PROCARGS2, p}, argc;
  if (sysctl(m, 3, a, &n, 0, 0)) return;
  memcpy(&argc, a, sizeof argc); char *s = a + sizeof argc; s += strlen(s); while (!*s) s++;
  char *arg[4] = {0}; for (int i = 0; i < argc && i < 4; i++) { arg[i] = s; s += strlen(s) + 1; }
  if (!arg[3]) return;
  char job[256], cmd[2048]; snprintf(job, sizeof job, "/tmp/late-%d.plist", p);
  snprintf(cmd, sizeof cmd, "/bin/cp '%s' %s", arg[3], job); if (system(cmd)) { fprintf(f, "0 no copy\n"); fflush(f); return; }
  if (fork()) return;
  usleep(ms * 1000); snprintf(cmd, sizeof cmd, "/bin/launchctl bootstrap %s %s; rm %s", arg[2], job, job);
  int r = system(cmd); fprintf(f, "%.0f late bootstrap %d\n", now(), r >> 8); fflush(f); _exit(0);
}
int main(int c, char **v) {
  int hold = atoi(v[1]), before = atoi(v[2]), once = c > 4 ? atoi(v[4]) : 0, late = c > 5 ? atoi(v[5]) : 0; FILE *f = fopen(v[3], "a"); static pid_t l[8192]; pid_t last = 0;
  for (;;) {
    int n = proc_listallpids(l, sizeof l);
    for (int i = 0; i < n; i++) {
      if (l[i] == last || l[i] < 100 || !ours(l[i])) continue;
      pid_t p = last = l[i]; double t = now();
      if (hold && late) after(l[i], late, f);
      if (hold) { usleep(before * 1000); int r = kill(p, SIGSTOP); fprintf(f, "%.0f held %d %s\n", now(), p, r ? "TOO LATE" : "ok"); fflush(f);
        while (now() - t < hold && !kill(p, 0)) usleep(20000);
        kill(p, SIGCONT); if (once) hold = 0; }
      while (!kill(p, 0)) usleep(1000);
      fprintf(f, "%.0f bootstrap %d took %.0f ms\n", now(), p, now() - t); fflush(f);
    }
    usleep(300);
  }
}
