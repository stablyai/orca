// dry-run.mjs <server template> <node binary>: the second Orca and the 6768 gate, without a desktop.
import {
  GUESSED_PORT, SPARE_PORT, layOutSecondOrca, openGate, ownerByPort, say, serverKeyAt, short, startSecondOrca, stopSecondOrca
} from './second-orca.mjs'

const [, , template, node] = process.argv
let gate = null
let ok = false
try {
  const layout = await layOutSecondOrca(template, node)
  say('laid out', layout.slot, layout.node)
  const key = await startSecondOrca(layout)
  say(`second Orca answers on ${SPARE_PORT} with key ${short(key)}`)
  gate = await openGate(ownerByPort, (owner) => owner.startsWith('node/') || owner.startsWith('MainThread/'))
  const before = await serverKeyAt(GUESSED_PORT, 3000)
  gate.armed = true
  const first = await serverKeyAt(GUESSED_PORT, 3000)
  const second = await serverKeyAt(GUESSED_PORT)
  say(`6768 gate: before ${before === null ? 'silent' : 'ANSWERED'}, first ${first === null ? 'silent' : 'ANSWERED'}, then ${second === key ? 'the second Orca' : `WRONG (${second})`}`)
  await stopSecondOrca()
  const again = await startSecondOrca(layout)
  say(`after a restart the key is ${again === key ? 'the same' : 'DIFFERENT'}`)
  ok = before === null && first === null && second === key && again === key && gate.answered === 1
} catch (error) {
  say(String(error?.stack ?? error).slice(0, 900))
} finally {
  await gate?.close()
  await stopSecondOrca()
}
say(ok ? 'DRY RUN OK' : 'VERDICT NO RESULT dry run: setup failed')
process.exit(ok ? 0 : 2)
