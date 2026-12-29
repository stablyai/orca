# An SSH host's server with a missing or altered file. Written before any run; never loosened.
BUILDS  base = main 5dad57c52b2, head = the same commit plus the fix commit. Both built from source here and laid over the published 1.4.326-adhoc.20261228145816 package of that same commit (same server files in both).
HOST    Debian 12 in docker with a real sshd, ~/.orca-remote on its own 1.6 GB disk. x64 and arm64. Server on Node and on Bun (local policy file only, the live policy is not touched). 4 live terminals.
A MISSING  server stopped, bin/orca-provider-exec deleted, connect 3 times. base/Node: all 3 fail with today's text. base/Bun: the first fails; later ones are only recorded (Bun has its own way back to Node). head: the first connect serves, same runtime,
           the file is back with its old hash, exactly 1 install, connects 2 and 3 install nothing.
B ALTERED  the same with one changed byte (same size).
C RUNNING  file deleted while the server runs, reconnect: same server process, no install.
D TWO      (head) two desktops connect at the same moment, then 4 s apart: 1 server, 1 install in total, both desktops get answers (one that is told to wait may connect once more).
E FULL     (head) disk with 3 MB left: today's text, no file of the slot changed, no second install by itself in 60 s; after space is made the next connect serves.
F CUT      (head) network away for 60 s in the middle of the install: afterwards the host serves again within 5 connects, 60 s apart, without anyone touching the host.
ALWAYS  the 4 shells are the same processes, and one takes a command after each repair. A failed step fails the arm. A fault of the script is reported, fixed and run again; both runs are named.
G LIST     each file of the slot removed and altered once in a copy: which give exactly this error. Information, no pass or fail.

# After run 52406013574 (first code; script faults)
FOUND   An altered file gives another text ("The bundled runtime returned invalid readiness identity"), which the first code did not repair. The fix now covers both; B and "today's text" mean that text for an altered file.
FAULTS  1.6 GB disk was too small for the Bun server (now 4 GB, so Bun was not tested in that run); the list G used an invalid nonce; the driver's own Escape keys opened bash's completion list and swallowed typed text (Ctrl+C first).
H JOIN  added: a desktop that never used the host joins while a file is altered and the server is stopped: it gets a working server.
Everything is run again with the new code, both arms.

# After run 52414078217: that run stands as judged by the rule above (Node: every step passed on both chips; Bun: 6 jobs red)
Bun expectations of mine that were wrong: with the unfixed app a damaged Bun server does not leave the host down; after two failed starts within the same connect the host moves to its Node server. So "before" on Bun = serves, but on Node.
Run 3, Bun only, written before it starts. Each case on its own fresh host, because a host that left Bun stays on Node.
FULL  (head) disk with 3 MB left: Node takes over in the same connect, at most 1 install tried, no file of the Bun slot changed.
CUT   (head) as F above.
JOIN  (base and head) a new desktop that has not downloaded the Bun server connects alone to a damaged, stopped host: a server within 3 connects, and the first desktop can go on. head may not be worse than base.
