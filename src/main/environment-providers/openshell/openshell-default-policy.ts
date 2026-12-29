// OpenShell 0.1.9's built-in sandbox policy plus what Orca needs:
// - /dev/pts and /dev/ptmx: without them Landlock refuses forkpty and orcad cannot start.
// - one network rule that names no binary and so allows nothing: a policy with zero rules runs
//   the sandbox offline, without the egress proxy that drafts reviewable rules from blocked
//   connections. Orca lists those drafts so the user can approve them.
export const ORCA_OPENSHELL_DEFAULT_POLICY = `version: 1
filesystem_policy:
  include_workdir: true
  read_only:
    - /bin
    - /usr
    - /lib
    - /proc
    - /dev/urandom
    - /etc
    - /var/log
  read_write:
    - /tmp
    - /dev/null
    - /dev/pts
    - /dev/ptmx
landlock:
  compatibility: best_effort
network_policies:
  orca_egress_review:
    endpoints:
      - host: egress-review.invalid
        port: 443
    binaries: []
`
