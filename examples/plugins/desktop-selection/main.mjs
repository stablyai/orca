export default function activate(orca) {
  let pending
  let timeout
  function clear() {
    clearTimeout(timeout)
    pending = undefined
  }

  orca.panels.handle('draft.take', (_, { panel }) => {
    if (panel.contributionId !== 'draft' || !pending) {
      return null
    }
    const draft = pending
    clear()
    return draft
  })

  // This sample sends only to the local worker and deliberately has no network destination.
  orca.panels.handle('draft.send', (input) => ({ received: Boolean(input?.question) }))

  orca.commands.register('draft', async (args, { signal }) => {
    const activation = args?.desktopActivation
    if (!activation || !orca.host.has('desktop.availability')) {
      return 'Use Desktop… in the plugin details, or type a report in the sidebar.'
    }
    const support = await orca.host.call('desktop.availability')
    if (!support.pick) {
      return 'Open Selection draft in the sidebar to type a report.'
    }
    const result = await orca.host.call('desktop.pick', { activation }, { signal })
    if (result.kind === 'cancelled') {
      return
    }
    clear()
    pending = result
    timeout = setTimeout(clear, 30_000)
    if (support.floatingPanel) {
      try {
        await orca.host.call('desktop.showPanel', { activation, panelId: 'draft' }, { signal })
        return
      } catch {
        // The sidebar can still take the draft until it expires.
      }
    }
    orca.panels.post('draft.available')
  })
}
