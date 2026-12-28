# Does heavy output ever stop for good on an SSH host? Written before the runs.
WHY      In the memory runs 5 of 12 Bun sessions on x64 had a flood (seq 1 1000000) that froze mid-way for 60 s without memory pressure; 0 of 12 on arm64, 0 or 1 of 24 on Node.
RUN      Same host, same steps before (drop, kill of the server), no memory limit. node, bun, node2, bun-daemon in rotated order; 150 floods each. 8 clean x64 runners, 2 arm64.
STALL    45 s without the end marker. Then recorded: is seq still blocked on the host, the app's log, and whether a tab switch, Enter or a reconnect brings it back.
RULE     The Bun server is at fault if its stall rate per flood is over Node's with a one-sided Fisher test below 0.05. No stall at all in 1,200 floods puts the rate below 0.25 % (95 %).
