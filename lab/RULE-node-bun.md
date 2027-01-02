# Does the Bun terminal service leave the renderer in the high state more often? Written before any counted run

Jobs `count1`..`count15` of run 4, the published 1.4.330 AppImage in all arms, only the terminal service differs. No V8 flags.
One session: 45 s rest, three times a key / new terminal / close with 12 s rests, typing beside a flood, then 11 times six prints of 1,000,000 lines and 22 s rest.
15 jobs of 4 sessions (2 Node, 2 Bun, order swapped every second job): 30 sessions and 330 rests per arm.

- High: renderer PSS 22 s after the last print is more than 80 MB above the same session's first rest. (Seen so far: nothing between 55 and 110.)
- Value of a session: its share of high rests. Sessions are the unit, because rests within one app are not independent.
- Answer: difference of the arm means, Bun minus Node, with a 95 % interval from Welch's t over sessions.
  - Whole interval above 0: Bun really makes it more frequent. Whole interval below 0: less frequent.
  - Else, if the interval lies inside -18..+18 points: no effect of the size seen before (38 % against 56 %). Else unanswered.
- Shown beside it: the same for the first rest only, per chip, and mean PSS per arm.
- A failed session is reported and not replaced. At least 24 sessions per arm are needed. Judged once.

Seen before this was written: run 2 (16 sessions, one rest each): high 2 of 8 Node, 2 of 8 Bun. Run 3: first rest 0 of 14 Node, 2 of 14 Bun;
20 rests in one app: Node 16 high, Bun 12. Earlier lab: 15 of 40 Node, 22 of 39 Bun.
