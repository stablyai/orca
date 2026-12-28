# Does heavy output ever stop for good on an SSH host? Written before the runs.
WHY      In the memory runs 5 of 12 Bun sessions on x64 had a flood (seq 1 1000000) that froze mid-way for 60 s without memory pressure; 0 of 12 on arm64, 0 or 1 of 24 on Node.
RUN      Same host, same steps before (drop, kill of the server), no memory limit. node, bun, node2, bun-daemon in rotated order; 150 floods each. 8 clean x64 runners, 2 arm64.
STALL    45 s without the end marker. Then recorded: is seq still blocked on the host, the app's log, and whether a tab switch, Enter or a reconnect brings it back.
RULE     The Bun server is at fault if its stall rate per flood is over Node's with a one-sided Fisher test below 0.05. No stall at all in 1,200 floods puts the rate below 0.25 % (95 %).

RESULT 1 Bun 14 of 2,349 (5/1,200 with the Node daemon, 9/1,149 with the Bun daemon), Node 6 of 2,400. p = 0.052: the rule does not blame Bun, but it is too close to clear it. Node freezes too.
RUN 2    Written before it starts, judged alone and by the same rule: x64 runners 11-18, 250 floods each (4,000 Bun, 4,000 Node), up to 8 freezes per setup. New: what the server's own copy of the terminal holds during a freeze, and the screen after Enter, to find the cause.
