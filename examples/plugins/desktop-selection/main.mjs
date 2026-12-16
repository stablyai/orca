import { randomUUID } from 'node:crypto'

export default function activate(orca) {
  const pending = new Map()

  function discard(id) {
    clearTimeout(pending.get(id)?.timer)
    pending.delete(id)
  }

  function isDraft(panel) {
    return panel.surface === 'panel' && panel.contributionId === 'draft'
  }

  orca.panels.handle('draft.offer', (_, { panel }) => {
    if (!isDraft(panel)) {
      return null
    }
    let available = null
    for (const [id, draft] of pending) {
      if (draft.recipient === panel.id) {
        return { id, targeted: true }
      }
      if (!draft.recipient) {
        available ??= { id, targeted: false }
      }
    }
    return available
  })

  orca.panels.handle('draft.read', ({ id }, { panel, signal }) => {
    const draft = pending.get(id)
    if (!draft || !isDraft(panel) || signal.aborted) {
      return null
    }
    // Only an explicit Load action claims an untargeted sidebar offer.
    draft.recipient ??= panel.id
    return draft.recipient === panel.id ? draft.selection : null
  })

  orca.panels.handle('draft.ack', ({ id }, { panel }) => {
    if (isDraft(panel) && pending.get(id)?.recipient === panel.id) {
      discard(id)
    }
  })

  orca.panels.handle('draft.send', (input) => ({ received: Boolean(input?.question) }))

  orca.commands.register('draft', async (args, { signal }) => {
    const activation = args?.desktopActivation
    if (!activation || !orca.host.has('desktop.availability')) {
      return 'Use Desktop… in the plugin details, or type a report in the sidebar.'
    }
    const support = await orca.host.call('desktop.availability', {}, { signal })
    if (!support.pick) {
      return 'Open Selection draft in the sidebar to type a report.'
    }
    const selection = await orca.host.call('desktop.pick', { activation }, { signal })
    if (selection.kind === 'cancelled' || signal.aborted) {
      return
    }
    let recipient
    if (support.floatingPanel) {
      const opened = await orca.host.call(
        'desktop.showPanel',
        { activation, panelId: 'draft' },
        { signal }
      )
      recipient = opened.instanceId
      if (!recipient) {
        throw new Error('Missing preview identity')
      }
    }
    if (signal.aborted) {
      return
    }
    const id = randomUUID()
    pending.set(id, { selection, recipient, timer: setTimeout(() => discard(id), 30_000) })
    orca.panels.post('draft.available', null, { panel: recipient })
  })
}
