import os, sys, threading, time
from lab import *
KINDS = {
  'mainearly': lambda c: silent_fifo(c, 'orca-profile-index.json'),
  'mainlate': lambda c: silent_fifo(c, 'host-account-launch-env.json'),
  'loopearly': lambda c: silent_fifo(c, 'cli/bin/orca'),
  'loopmid': lambda c: silent_fifo(c, 'profiles/local-default/orca-worktree-removals.json'),
  'publish': None, 'publishmain': None,
}
def go(kind):
    c = Case(kind); c.install(); fd = None
    try:
        if KINDS[kind]: KINDS[kind](c)
        else: fd = full_pipe(f'{c.home}/stdout', c.own)
        c.launch(f'{c.home}/stdout' if fd else None)
        time.sleep(40)
        if kind == 'publishmain': block_main_thread(c); time.sleep(2)
        c.note('state', alive=c.alive(), main=c.main_thread(), daemon=c.daemon(), family=[a[-90:] for _, a in c.family()] if c.alive() else None)
        if c.alive():
            time.sleep(max(0, 182 - c.age())); c.check()
    except Exception as e: c.note('fault', error=repr(e)[:600])
    finally: c.stop()
ts = [threading.Thread(target=go, args=(k,)) for k in sys.argv[1:]]
[t.start() for t in ts]; [t.join() for t in ts]
