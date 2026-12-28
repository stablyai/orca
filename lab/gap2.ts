// As gap.ts, but the probe needs a forward that is up: it fails if there is none or if it is dropped meanwhile. Requests keep asking, as the app does after a lost server.
const root = process.argv[2] + '/src/main/managed-server/lifecycle/'
const { OrcadManagedTunnelManager } = await import(root + 'orcad-managed-tunnel-manager.ts')
const serving = await import(root + 'orcad-managed-serving.ts')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function scenario(name: string, old: 'none' | 'waiting' | 'settled', requests: boolean) {
  const id = `env-${name}`
  const target: any = { id: 't', label: 'x', generation: 1, orcadFence: { environmentId: id, state: 'active' }, orcadEnvironmentId: id }
  const access = { sshTargetId: 't', sshTargetGeneration: 1, localPort: 5, remotePort: 6 }
  const env: any = { id, name, runtimeId: 'r', createdAt: 1, connectionDependency: 'ssh-tunnel', orcadDeployment: { kind: 'ssh', ...access }, sshAccess: access }
  const connection: any = { getConnectGeneration: () => 1 }
  let n = 0, up: string | null = null, launched = false
  const log: string[] = []; const t0 = { at: 0 }
  const probe = async () => {
    const mine = up
    if (!launched) { await sleep(old === 'settled' ? 5 : 900); return false }
    await sleep(40)
    const ok = mine !== null && up === mine
    log.push(`${Date.now() - t0.at}ms ${ok ? 'answered' : 'FAILED'}`)
    return ok
  }
  const m = new OrcadManagedTunnelManager({
    getConnectionManager: () => ({ connect: async () => connection }) as any,
    getTargetStore: () => ({ getTarget: () => target }) as any,
    forwardManager: { setCallbacks() {}, addForward: async (_t: any, _c: any, localPort: number, _h: any, remotePort: number) => { await sleep(30); up = `f${++n}`; return { id: up, localPort, remotePort } }, removeForwardAndWait: async () => { up = null; await sleep(20) }, closeAll: async () => {} } as any,
    ensureServing: (input: any) => serving.ensureManagedOrcadServing({ ...input, probe })
  } as any)
  launched = true; await m.ensure(env); launched = false
  serving.forgetManagedOrcadServingVerdict(id)
  if (old !== 'none') { const c = m.checkServing(env); if (old === 'settled') await c }
  await sleep(100)
  launched = true; log.length = 0; t0.at = Date.now()
  let on = requests
  void (async () => { while (on) { void m.checkServing(env).catch(() => {}); await sleep(5) } })()
  const fixed = process.argv[3] === 'fixed'
  if (fixed) serving.forgetManagedOrcadServingVerdict(id)
  await sleep(2)
  await m.rebuild(env)
  on = false
  console.log(`${name}: rebuilt after ${Date.now() - t0.at} ms | probes: ${log.join(', ')}`)
}
console.warn = () => {}
for (const old of ['none', 'waiting', 'settled'] as const) for (const r of [false, true]) await scenario(`old check ${old}, ${r ? 'requests keep coming' : 'no requests'}`, old, r)
process.exit(0)
