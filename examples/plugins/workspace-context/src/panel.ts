import {
  checkSave,
  discardDraft,
  drafts,
  draftStatus,
  editDraft,
  saveDraft,
  recordSave,
  tooLarge,
  type Draft
} from './inline-draft'
import { inlineSizeWarning, launches, type Selection, type Source } from './protocol'

const agent = document.querySelector<HTMLSelectElement>('#agent')!
const files = document.getElementById('files')!
const notice = document.getElementById('notice')!
const heading = document.getElementById('workspace')!
const rows = document.querySelector<HTMLTemplateElement>('#file-row')!
const form = document.querySelector<HTMLTemplateElement>('#edit-form')!
const sections = document.querySelectorAll<HTMLButtonElement>('nav button')
let workspaceKey: string | null = null
let sources: Source[] = []
let category = 'Instructions'
let opened: {
  button: HTMLButtonElement
  editor: HTMLElement
  refresh?: () => void
} | null = null
let scanGeneration = 0
let contextGeneration = 0

for (const name of launches) {
  agent.add(new Option(name, name))
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

orca.plugin.on('context.saveFinished', ({ workspaceKey, target, saveId, result }) => {
  const key = JSON.stringify([workspaceKey, target])
  recordSave(key, saveId, result)
  refreshEditor(key)
})

function refreshEditor(key: string) {
  if (opened?.editor.dataset.key === key) {
    opened.refresh?.()
  }
}

function collapse() {
  if (!opened) {
    return
  }
  opened.button.removeAttribute('aria-expanded')
  opened.editor.hidden = true
  opened.editor.replaceChildren()
  opened = null
}

async function openFile(file: Source, button: HTMLButtonElement, editor: HTMLElement) {
  if (button.hasAttribute('aria-busy')) {
    return
  }
  const close = opened?.button === button
  collapse()
  if (close || !workspaceKey) {
    return
  }
  notice.textContent = ''
  const row = { button, editor }
  opened = row
  button.setAttribute('aria-busy', 'true')
  const selection: Selection = { workspaceKey, entry: file.entry, target: file.target }
  const key = JSON.stringify([workspaceKey, file.target])
  let draft = drafts.get(key)
  try {
    if (draft?.pending?.state === 'timedOut') {
      await checkSave(key)
      if (opened !== row) {
        return
      }
      draft = drafts.get(key)
    }
    const result = await orca.plugin.request('context.open', {
      ...selection,
      hasDraft: Boolean(draft)
    })
    if (opened !== row) {
      return
    }
    if (!draft) {
      if (result.kind === 'tab') {
        opened = null
        return
      }
      draft = {
        workspaceKey: selection.workspaceKey,
        file,
        original: result.text,
        text: result.text,
        digest: result.digest,
        message: ''
      }
    }
    draft.readOnlyReason =
      result.kind === 'tab'
        ? 'This file opened in its Orca workspace. Copy your draft into that tab before discarding it here.'
        : result.readOnlyReason
  } catch (error) {
    if (opened !== row) {
      return
    }
    if (!draft) {
      opened = null
      notice.textContent = errorText(error)
      return
    }
    if (draft.pending?.state !== 'saving') {
      draft.readOnlyReason = `${errorText(error)} Copy your draft before discarding it.`
    }
  } finally {
    button.removeAttribute('aria-busy')
  }
  button.setAttribute('aria-expanded', 'true')
  editor.hidden = false
  showEditor(editor, file, selection, key, draft)
}

function showEditor(
  editor: HTMLElement,
  file: Source,
  selection: Selection,
  key: string,
  draft: Draft
) {
  editor.replaceChildren(form.content.cloneNode(true))
  const area = editor.querySelector('textarea')!
  const save = editor.querySelector<HTMLButtonElement>('.save')!
  const discard = editor.querySelector<HTMLButtonElement>('.discard')!
  const status = editor.querySelector<HTMLElement>('[role="status"]')!
  function showStatus(message = '') {
    status.textContent = draftStatus(key, message)
  }
  area.setAttribute('aria-label', `Edit ${file.name}`)
  area.value = draft.text
  editor.querySelector('.destination')!.textContent = file.target
  discard.onclick = () => {
    discardDraft(key)
    const button = opened?.button
    collapse()
    if (sources.some((source) => source.target === file.target)) {
      button?.focus({ preventScroll: true })
    } else {
      listFiles()
    }
  }
  if (opened?.editor === editor) {
    opened.refresh = update
  }
  if (draft.readOnlyReason) {
    save.remove()
    editor.querySelector('.hint')!.textContent = draft.readOnlyReason
  }

  function update() {
    const saving = draft.pending?.state === 'saving'
    const dirty = draft.text !== draft.original
    const oversized = dirty && tooLarge(draft.text)
    area.readOnly = saving || Boolean(draft.readOnlyReason)
    save.disabled = Boolean(draft.readOnlyReason || draft.pending) || !dirty || oversized
    discard.hidden = !drafts.has(key)
    discard.disabled = saving
    showStatus(saving ? 'Saving…' : oversized ? inlineSizeWarning : draft.message)
  }
  area.oninput = () => {
    editDraft(key, draft, area.value)
    update()
  }
  save.onclick = async () => {
    const saving = saveDraft(key, draft, selection)
    update()
    await saving
    refreshEditor(key)
    if (draft.pending?.state === 'timedOut') {
      await checkSave(key)
      refreshEditor(key)
    }
  }
  area.onkeydown = (event) => {
    const modifier = navigator.userAgent.includes('Mac') ? event.metaKey : event.ctrlKey
    if (modifier && event.key.toLowerCase() === 's') {
      event.preventDefault()
      save.click()
    }
  }
  update()
}

const scopeLabel = {
  User: 'All workspaces',
  Project: 'This workspace',
  OtherWorkspace: 'Other workspace'
} satisfies Record<Source['scope'], string>

function listFiles() {
  collapse()
  const fragment = document.createDocumentFragment()
  const seen = new Set<string>()
  const retained = [...drafts.values()]
    .filter((draft) => draft.workspaceKey === workspaceKey)
    .map(({ file }) => ({ ...file, name: `${file.name} (unsaved draft)` }))
  for (const file of [...sources, ...retained]) {
    if (
      file.kind !== category ||
      !file.launches.some((name) => name === agent.value) ||
      seen.has(file.target)
    ) {
      continue
    }
    seen.add(file.target)
    const contents = document.importNode(rows.content, true)
    const button = contents.querySelector<HTMLButtonElement>('.file')!
    const editor = contents.querySelector<HTMLElement>('.editor')!
    editor.dataset.key = JSON.stringify([workspaceKey, file.target])
    button.title = file.entry === file.target ? file.entry : [file.entry, file.target].join(' → ')
    contents.querySelector('.name')!.textContent = file.name
    contents.querySelector('.scope')!.textContent = scopeLabel[file.scope]
    button.onclick = () => void openFile(file, button, editor)
    fragment.append(contents)
  }
  files.replaceChildren(fragment)
  if (workspaceKey) {
    notice.textContent = seen.size ? '' : `No ${category.toLowerCase()} found for ${agent.value}.`
  }
}

async function scan() {
  const id = workspaceKey
  const generation = ++scanGeneration
  sources = []
  listFiles()
  notice.textContent = id ? 'Reading files…' : 'Select a workspace in Orca.'
  if (!id) {
    return
  }
  try {
    const catalog = await orca.plugin.request('context.scan', { workspaceKey: id })
    if (generation !== scanGeneration) {
      return
    }
    sources = catalog.sources
    listFiles()
  } catch (error) {
    if (generation === scanGeneration) {
      notice.textContent = errorText(error)
    }
  }
}

for (const tab of sections) {
  tab.onclick = () => {
    if (category === tab.textContent) {
      return
    }
    category = tab.textContent
    for (const item of sections) {
      item.setAttribute('aria-pressed', String(item === tab))
    }
    listFiles()
  }
}
agent.onchange = listFiles
document.getElementById('refresh')!.onclick = () => void scan()
orca.on('workspace.changed', async ({ context }) => {
  const generation = ++contextGeneration
  try {
    const key = context ? await orca.plugin.request('context.current', {}) : null
    if (generation !== contextGeneration) {
      return
    }
    heading.textContent = context?.displayName || 'Context'
    if (key === workspaceKey && (key || notice.textContent)) {
      return
    }
    workspaceKey = key
    void scan()
  } catch (error) {
    if (generation === contextGeneration) {
      heading.textContent = 'Context'
      workspaceKey = null
      ++scanGeneration
      sources = []
      listFiles()
      notice.textContent = errorText(error)
    }
  }
})
