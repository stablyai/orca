/* oxlint-disable eslint/curly, eslint/no-unused-vars -- throwaway lab driver, never merged */
import { hx, hostState, sleep, must, until, log, shot } from './lib.mjs'
import * as ui from './ui.mjs'
/** What can restart or renumber the output, or change the screen, while a flood runs. After each one, short new output must show. */
export async function events({ p, step, row, G }) {
  const fresh = async (name) => {
    const id = `e${Date.now().toString(36)}`
    await ui.type(`seq 1 60; echo new-${id}-$((40+2))`)
    const s = await ui.see(new RegExp(`new-${id}-42`), 15000).catch(async () => {
      await shot(`lost-${name}`)
      return ''
    })
    await sleep(600)
    const lines = (await ui.screen()).split('\n').map((l) => l.trimEnd()).filter(Boolean)
    const at = lines.indexOf(`new-${id}-42`)
    let good = 0
    while (good < Math.min(60, at) && lines[at - 1 - good] === String(60 - good)) good++
    return { shown: Boolean(s), good, room: Math.min(60, at), after: lines.slice(at + 1) }
  }
  const doing = {
    resize: async () => {
      await p().setViewportSize({ width: 1200, height: 760 })
      await sleep(500)
      await p().setViewportSize({ width: 1600, height: 1000 })
    },
    clear: async () => {},
    reconnect: async () => {
      await ui.disconnect('h1')
      await ui.connect('h1')
      await row(G)
    },
    'server killed': async (n) => {
      const { serverPid } = hostState('h1')
      hx('h1', `kill -KILL ${serverPid}`)
      await until('a new server', () => { const s = hostState('h1'); return s.server !== 'none' && s.serverPid !== serverPid }, 120000, 1000).catch(async () => {
        n.byHand = true
        await ui.disconnect('h1').catch(() => {})
        await ui.connect('h1')
        await row(G)
      })
      await sleep(8000)
    },
    'daemon killed': async (n) => {
      const { daemonPid } = hostState('h1')
      hx('h1', `kill -KILL ${daemonPid}`)
      await sleep(12000)
    }
  }
  for (const [name, act] of Object.entries(doing)) {
    await step(`event during a flood: ${name}`, async (n) => {
      n.rounds = []
      for (let i = 0; i < (/killed/.test(name) ? 2 : 6); i++) {
        await ui.newTerminal()
        await ui.run('h1', 'true')
        const id = `g${Date.now().toString(36)}`
        await ui.type(`${name === 'clear' ? 'seq 1 400000; clear; ' : ''}seq 1 1000000; echo over-${id}-$((40+2))`)
        await sleep(200 + i * 250)
        await act(n)
        const over = await ui.see(new RegExp(`over-${id}-42`), 25000).then(() => true, () => false)
        const r = { over, ...(await fresh(name).catch((e) => ({ error: e.message.slice(0, 200) }))) }
        if (!r.shown) {
          // The program may have ended with its host; a new terminal must work then.
          await ui.newTerminal()
          r.inNewTerminal = (await fresh(`${name}-new`)).shown
        }
        n.rounds.push(r)
        log(name, r)
      }
      must(n.rounds.every((r) => (r.shown ? r.good === r.room && r.after.length === 1 : r.inNewTerminal && /daemon killed/.test(name))), 'new output is missing or wrong')
    })
  }
}
