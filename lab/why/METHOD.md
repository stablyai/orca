WHY DOES THE WINDOW KEEP ITS EMPTY HEAP SINCE #86051? Written before any run.
IDEA Before #86051 the page-drawn cursor blinked with an endless page animation, so the page did a frame's work all the time. That idle work makes the garbage that brings on the full collection which gives the empty heap of the output back. #86051 blinks with a timer twice a second, so an idle window hardly allocates and no full collection comes.
MODES as-built. "!" still: the cursor's animation switched off by a style. "~" animated: such an animation put on the focused cursor, off after 5 idle minutes, as before.
ARMS pre51, pre51!, post51, post51~, m27, m27~. Same session as lab/hold: 5 terminals, 60 s, 3 x "seq 1 1000000", readings after 10, 60, 390 s, then a forced clean-up (LIVE). All with --trace-gc. No GPU.
RUNS 4 runners (2 x64, 2 arm64), each arm twice per runner, order rotated: 8 sessions per arm.
RELEASED the renderer holds at most 50 MB more than its own LIVE.
RULES 1 NEEDED pre51 released at 390 s in at least 7 of 8 and pre51! in at most 3 of 8: without the animation the old build keeps it too, so nothing else in #86051 is to blame.
2 ENOUGH post51 in at most 3 of 8 and post51~ in at least 7 of 8: the animation alone brings the release back.
3 TODAY rule 2 for m27.
4 COLLECTION in the traces of the renderer: every released session has a full collection after the output ended, every kept one has none (exceptions listed).
1 + 2 + 4 = the idea is right. 1 fails = other parts are switched one by one next. Anything else = open.
After the trial (52335816471, short waits, not counted): script unchanged except a fresh profile for every session. Traces, styles and heap by space work.
