// LAB ONLY. Appended to perf.mjs in place of its main loop: which order of wait and command gives which answer?
const REPS = +(process.env.REPS ?? 100),
  put = (o) => appendFileSync(OUT, `${JSON.stringify({ job: process.env.JOB_N ?? '0', ...o })}\n`)
const strip = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g')
const plain = (b) =>
  b
    .toString('latin1')
    .replace(strip, '')
    .replace(/[^ -~\n]/g, '')
const cap = {}
async function dialog(x, i, how, lead, timeoutMs) {
  const s = await x.term('d')
  await run(s, `head -c 200000 ${AGENT}`)
  const chunks = [],
    tag = `D${++n}Z`
  let seenAt = null
  const paint = new Promise((r) => {
    let tail = ''
    s.on = (p) => {
      chunks.push(Buffer.from(p))
      tail = (tail + Buffer.from(p).toString('latin1')).slice(-600 - p.length)
      if (seenAt === null && tail.includes(tag)) {
        seenAt = performance.now()
        r()
      }
    }
  })
  let at,
    before = null
  const ask = () =>
    x
      .rpc('terminal.wait', { terminal: s.handle, for: 'tui-idle', timeoutMs })
      .then(
        (r) => r.wait.blockedReason ?? `none:${r.wait.satisfied}`,
        (e) => `err:${e.message.slice(0, 60)}`
      )
      .then((a) => {
        at = performance.now()
        before = Buffer.concat(chunks)
        return a
      })
  const type = (pre = '') =>
    s.type(
      `${pre}clear; head -c 60000 ${AGENT}; ${how === 'intact' ? 'echo; ' : ''}printf '${DIALOGS[i].join('\\n')}\\n%s' ${tag.slice(0, 2)}""${tag.slice(2)}; read -r x\r`
    )
  let w
  if (how === 'waitFirst') {
    w = ask()
    await sleep(150)
    type()
  } else if (how === 'echoFirst') {
    // The command is on screen, its dialog is not printed for another 600 ms.
    type('sleep 0.6; ')
    await sleep(200)
    w = ask()
  } else if (how === 'painted' || how === 'intact') {
    type()
    await paint
    await sleep(300)
    w = ask()
  } else if (lead) {
    // 'intact': the 60,000 byte cut ends on an escape byte, which eats the heading's first letter; echo ends it first.
    // The measured operation, with the wait held back by `lead` ms.
    type()
    const t = performance.now()
    while (performance.now() - t < lead) {}
    w = ask()
  } else {
    w = ask()
    type()
  }
  const why = await w
  await Promise.race([paint, sleep(3000)])
  const text = plain(before)
  const row = {
    v: x.v,
    i,
    how,
    lead,
    why,
    ms: seenAt === null ? null : +(at - seenAt).toFixed(1),
    dialogDrawn: before.toString('latin1').includes(tag),
    commandEchoed: text.replace(/\s/g, '').includes('Pressentertocontinue\\n%s')
  }
  if (how !== 'race' || (!why.startsWith('err') && row.ms < 100)) {
    row.lastText = text.slice(-260)
  }
  put(row)
  await sleep(100)
  if (how !== 'race' && !cap[`${how}${i}`]) {
    cap[`${how}${i}`] = 1
    writeFileSync(join(W, `cap-${how}-${i}.bin`), Buffer.concat(chunks))
  }
  s.on = null
  s.type('\r')
  await sleep(50)
  await x.rpc('terminal.close', { terminal: s.handle }).catch(() => {})
}
for (const v of V) {
  await boot(v)
  await OPS.warm(S[v])
}
const order = () =>
  V.map((q) => [Math.random(), q])
    .sort((p, q) => p[0] - q[0])
    .map((q) => S[q[1]])
for (let k = 0; k < 8; k++) {
  for (const how of ['waitFirst', 'echoFirst', 'painted', 'intact']) {
    for (const i of [0, 1]) {
      for (const x of order()) {
        await dialog(x, i, how, null, 15000)
      }
    }
  }
}
for (let k = 0; k < REPS; k++) {
  for (const lead of k % 5 === 0 ? [0, 3, 8, 20] : [0]) {
    for (const i of [0, 1]) {
      for (const x of order()) {
        await dialog(x, i, 'race', lead, 400)
      }
    }
  }
}
for (const x of Object.values(S)) {
  x.c.removeAllListeners('exit')
  process.kill(x.c.pid, 'SIGTERM')
}
await sleep(1500)
process.exit(0)
