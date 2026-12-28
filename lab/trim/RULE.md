# Start-up trim instead of the malloc setting on the server

Written before any counted number. One run.

**Builds:** the published v1.4.324 server packages, main `355b5c06623`, and main + fix (`nwparker/startup-malloc-trim`). Four servers side by side per job, each with its own file copy: `rel`, `same` (v1.4.324 again, the control), `main`, `fix`. Each is started by its own version's launch code: the generated SSH script, or the `orca serve` launch spec.

**Groups, 6 jobs each:** ssh-node x64, ssh-node arm64, serve-node x64, serve-node arm64, ssh-bun x64 (v1.4.324 has no ARM Bun server package). Per job: 12 speed rounds, 2 rest rounds, 1 busy round of 15 minutes. Even rounds start Node without a compile cache, like the first start after an update.

**Judged, `fix` against `rel`, per group:** median paired difference per job, then the one-sided 95% upper bound over the 6 jobs (Student's t).

| Row                                                                                                                                                                                                                                             | Limit                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Typing beside a flood                                                                                                                                                                                                                           | +1 ms                             |
| 50 MB output                                                                                                                                                                                                                                    | +2%                               |
| Start time, first start and later start separately                                                                                                                                                                                              | +3%                               |
| Private memory, server and daemon separately: 8 s after start (first and later start), after 5 quiet minutes, after work with 32 terminals, after that work plus 5 quiet minutes, and at 5, 10 and 15 minutes on a server that never goes quiet | +2% or +2 MB, whichever is larger |

A row passes under its limit. If the control's own bound (absolute mean plus the same margin) is not under the limit, the row has no answer. A missing job, round or number means no answer for that group.

**Claim "typing is faster than main":** only for ssh-node, and only if the two-sided 95% interval of `fix` minus `main` is below 0.

**Reported, not judged:** `fix` against `main` on every row, processor time.

**Separate check job, not judged by numbers above:** a logger around the trim function records every call. The start trim must end before the server reports ready, in every start. Longest pause, whether an idle trim ever runs while a client types slowly, and the same server with the function missing.
