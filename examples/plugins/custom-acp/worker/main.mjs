const HOST_METHOD = 'agent.configureCustomAcp'

function ensureHostMethod(orca) {
  if (!orca.host.has(HOST_METHOD)) {
    throw new Error('需要包含 Custom ACP 插件主机能力的 Orca 版本。')
  }
}

export default function activate(orca) {
  orca.panels.handle('custom-acp.read', async () => {
    ensureHostMethod(orca)
    return orca.host.call(HOST_METHOD, {})
  })

  orca.panels.handle('custom-acp.write', async ({ command }) => {
    if (typeof command !== 'string' || !command.trim()) {
      throw new Error('Enter the executable path.')
    }
    ensureHostMethod(orca)
    return orca.host.call(HOST_METHOD, { command: command.trim() })
  })

  orca.panels.handle('custom-acp.clear', async () => {
    ensureHostMethod(orca)
    return orca.host.call(HOST_METHOD, { command: null })
  })
}
