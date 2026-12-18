import { randomUUID } from 'node:crypto'

const draftLifetimeMs = 30_000

export default function activate(orca) {
  const pending = new Map()

  function discard(id) {
    clearTimeout(pending.get(id)?.timer)
    pending.delete(id)
  }

  function liveDraft(id) {
    const draft = pending.get(id)
    if (draft && Date.now() >= draft.expiresAt) {
      discard(id)
      return
    }
    return draft
  }

  function isDraft(panel) {
    return panel.surface === 'panel' && panel.contributionId === 'draft'
  }

  orca.panels.handle('draft.offer', (_, { panel }) => {
    if (!isDraft(panel)) {
      return null
    }
    let available = null
    for (const id of pending.keys()) {
      const draft = liveDraft(id)
      if (!draft) {
        continue
      }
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
    const draft = liveDraft(id)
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

  async function openPreview(activation, signal) {
    const { instanceId } = await orca.host.call(
      'desktop.showPanel',
      { activation, panelId: 'draft' },
      { signal }
    )
    if (!instanceId) {
      throw new Error('Missing preview identity')
    }
    return instanceId
  }

  orca.commands.register('recover', async (args, { signal }) => {
    const activation = args?.desktopActivation
    if (!activation || !orca.host.has('desktop.panelLoadFailed')) {
      return 'Use Desktop… to recover a failed preview.'
    }
    for (const id of [...pending.keys()].toReversed()) {
      const instanceId = liveDraft(id)?.recipient
      if (!instanceId) {
        continue
      }
      const { failed } = await orca.host.call('desktop.panelLoadFailed', { instanceId }, { signal })
      if (!failed) {
        continue
      }
      const current = () => !signal.aborted && liveDraft(id)?.recipient === instanceId
      if (!current()) {
        return
      }
      const recipient = await openPreview(activation, signal)
      if (!current()) {
        return
      }
      pending.get(id).recipient = recipient
      orca.panels.post('draft.available', null, { panel: recipient })
      return
    }
    return 'No failed preview is available.'
  })

  orca.commands.register('draft', async (args, { signal }) => {
    const activation = args?.desktopActivation
    if (!activation || !orca.host.has('desktop.availability')) {
      return 'Use Desktop… in the plugin details, or type a report in the sidebar.'
    }
    const support = await orca.host.call('desktop.availability', {}, { signal })
    if (!support.pick) {
      return 'Open Selection draft in the sidebar to type a report.'
    }
    let selection = await orca.host.call('desktop.pick', { activation }, { signal })
    if (selection.kind === 'cancelled' || signal.aborted) {
      return
    }
    const id = randomUUID()
    const expiresAt = Date.now() + draftLifetimeMs
    const timer = setTimeout(() => {
      selection = undefined
      pending.delete(id)
    }, draftLifetimeMs)
    try {
      const recipient = support.floatingPanel ? await openPreview(activation, signal) : undefined
      if (!selection || signal.aborted || Date.now() >= expiresAt) {
        return
      }
      pending.set(id, { selection, recipient, expiresAt, timer })
      orca.panels.post('draft.available', null, { panel: recipient })
    } finally {
      if (!pending.has(id)) {
        clearTimeout(timer)
      }
    }
  })
}
