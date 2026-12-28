// LAB ONLY. usage <pid>...: footprint, peak footprint, resident bytes and CPU ms of each
#include <libproc.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>
int main(int c, char **v) {
  mach_timebase_info_data_t t;
  mach_timebase_info(&t);
  for (int i = 1; i < c; i++) {
    struct rusage_info_v4 r;
    if (proc_pid_rusage(atoi(v[i]), RUSAGE_INFO_V4, (rusage_info_t *)&r)) {
      // A child may end between the listing and the read; the server and daemon may not.
      if (i > 2) continue;
      return 1;
    }
    double ms = (double)(r.ri_user_time + r.ri_system_time) * t.numer / t.denom / 1e6;
    printf("%llu %llu %llu %.1f\n", r.ri_phys_footprint, r.ri_lifetime_max_phys_footprint, r.ri_resident_size, ms);
  }
}
