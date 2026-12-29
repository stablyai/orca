import {
  loadDurableDraftFields,
  readDurableDraftFields,
  persistDurableDraftFields,
  updateDurableDraftField
} from '../../drafts/durable-draft-fields'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { durableDraftRowKey } from '../../drafts/durable-draft-rows'

/** Takes what was typed along to another computer. Files stay: they were uploaded to the first. */
export async function moveLauncherDraft(
  from: string,
  to: string,
  filesStayed: string,
  project: string | null
): Promise<false | { project: string | null }> {
  if (from === to) {
    return { project }
  }
  const source = durableDraftRowKey('workspaceCreate', '', from)
  const target = durableDraftRowKey('workspaceCreate', '', to)
  const loaded = await Promise.all([
    loadDurableDraftFields(source, from, 'retry'),
    loadDurableDraftFields(target, to, 'retry')
  ])
  if (!loaded.every(Boolean)) {
    return false
  }
  const origin = readDurableDraftFields(source)
  const before = readDurableDraftFields(target)
  const moved = (['prompt', 'note'] as const).map((field) => ({
    field,
    text: origin[field] ?? ''
  }))
  const existing = before.prompt?.trim() || before.note?.trim() || before.attachments
  if (existing && !moved.some(({ text }) => text.trim())) {
    if (origin.attachments) {
      updateDurableDraftField(
        target,
        'notice',
        [before.notice, filesStayed].filter(Boolean).join('\n'),
        to
      )
      await persistDurableDraftFields(target)
    }
    return { project: null }
  }
  for (const { field, text } of moved) {
    if (text.trim()) {
      // Something left there earlier is kept after it.
      updateDurableDraftField(
        target,
        field,
        (current) => (current.trim() && current !== text ? `${text}\n\n${current}` : text),
        to
      )
    }
  }
  // Who does it stays as shown; a bot belongs to its computer.
  const agent = origin.agentChoice
  if (agent && !origin.botChoice) {
    updateDurableDraftField(target, 'agentChoice', agent, to)
  }
  if ((agent && !origin.botChoice) || moved.some(({ text }) => text.trim())) {
    updateDurableDraftField(target, 'botChoice', '', to)
  }
  updateDurableDraftField(target, 'runHost', LOCAL_EXECUTION_HOST_ID, to)
  updateDurableDraftField(target, 'project', project ?? '', to)
  const notices = new Set([before.notice, origin.notice, origin.attachments && filesStayed])
  updateDurableDraftField(target, 'notice', [...notices].filter(Boolean).join('\n'), to)
  const after = readDurableDraftFields(target)
  if (
    !(await persistDurableDraftFields(target, [
      'agentChoice',
      'botChoice',
      'runHost',
      'project',
      'notice'
    ]))
  ) {
    for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[field] !== after[field]) {
        updateDurableDraftField(
          target,
          field,
          (current) => (current === (after[field] ?? '') ? (before[field] ?? '') : current),
          to
        )
      }
    }
    await persistDurableDraftFields(target)
    return false
  }
  for (const { field, text } of moved) {
    updateDurableDraftField(source, field, (current) => (current === text ? '' : current), from)
  }
  if (origin.notice) {
    updateDurableDraftField(
      source,
      'notice',
      (current) => (current === origin.notice ? '' : current),
      from
    )
  }
  return { project }
}
