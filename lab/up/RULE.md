# Published 1.4.326 and a build of main on the same profile

OLD: published v1.4.326. NEW: published hourly build v1.4.327-hourly.202612290002, commit 5c5656f888d of main.

One round has three sessions, each with a fresh profile: control (1.4.326 -> 1.4.326), upgrade (1.4.326 -> NEW, then NEW closed
and opened again) and reverse (NEW -> 1.4.326, then closed and opened again). Order rotates. Five rounds for each system.
At the switch a terminal prints without pause, one on screen prints 1,000 lines a second, another 120, two shells are idle and a chat exists.
Rounds numbered 0 are trials of the script and count for nothing.

BLOCKING for a system, if it happens in any upgrade or reverse session and in no control session there:

- a shell has gone or its terminal has another shell;
- a numbered line is missing, repeated or out of order, more than the most seen in one control session (for the terminal without
  pause only the kept scrollback can be checked);
- earlier terminal contents, the chat's history, old messages, listed sessions or search results differ or can't be read;
- the chat, messages or a new terminal don't work after the switch; or the app doesn't open or quit.
  What also happens in control is reported as "same as today".
  Throughput passes if the median over the rounds of (NEW / 1.4.326, median of five bursts of 1,000,000 lines, 300,000 on Windows) is at most 1.10. It is
  inconclusive if 1.4.326's own rounds differ by more than 20% and the median is above 1.10.
  A fault of the script or runner is named, and that round is run once more. Nothing else is rerun or left out.
