const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// Steady work that never leaves two quiet minutes: output, RPCs, and terminals that come and go.
export const busy = async (x, on, run) => {
  try {
    x.t1.type('while :; do seq 1 6000; sleep 0.05; done\r')
    while (on()) {
      const t = await x.term()
      await run(t, 'seq 1000001 1006000')
      await x.rpc('terminal.close', { terminal: t.handle })
      for (let i = 0; i < 5; i++) {
        await x.rpc('worktree.list', {})
        await sleep(300)
      }
    }
    x.t1.type('\x03')
  } catch (e) {
    return e.message.slice(0, 300)
  }
}
// One key every 0.3 s for 6 minutes: quiet enough for the idle trim, but somebody is typing.
export const slowKeys = async (x, r, put) => {
  x.t2.type('cat >/dev/null\r')
  await sleep(300)
  for (const end = Date.now() + 360_000; Date.now() < end;) {
    const w = x.t2.until('k', 10000),
      at = Date.now(),
      t = performance.now()
    x.t2.type('k')
    await w
    put({
      r,
      op: 'key',
      v: x.v,
      at,
      pid: x.c.pid,
      daemon: x.daemon,
      ms: +(performance.now() - t).toFixed(2)
    })
    await sleep(300)
  }
}
