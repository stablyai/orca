# What does Orca's Linux malloc setting save and cost?

Since #85833 Orca starts servers over SSH on Linux with `GLIBC_TUNABLES=glibc.malloc.mmap_threshold=16384`. Written before any counted number of this run.

One build (`d8f38ced90f`), six servers side by side on one machine, each with its own copy of the files: Node and Bun, each as `plain` (no setting), `same` (control) and `tun` (with the setting and its marker, as the SSH launch does it). 6 jobs on x64 and 6 on arm64, 16 rounds each. Even rounds start Node without a compile cache, like the first start after an update; odd rounds with the cache of the round before.

**Speed, judged:** difference `tun` minus `plain` in the same round, median per job, then the one-sided 95% upper bound over the jobs (Student's t). _Not slower_ when it is under +1 ms (typing beside a flood) and +2% (50 MB of output). No answer when the control leaves these limits.

**Reported, not judged:** private memory at idle and with 32 terminals, start-up time, processor time.

A missing job, round or number means no answer. One run.

## Follow-up: memory after a rest (added before its run; description only, no pass or fail)

One x64 and one arm64 job, 2 rounds (cold, warm cache), same servers. Memory at 8 s, after 5 quiet minutes, after work with
32 terminals, and after 5 more quiet minutes. It exists because servers return freed memory after two quiet minutes, which
every earlier reading was too early to see. The judged run above is unchanged.
