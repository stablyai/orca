import { draftText, tooLarge, type Draft } from './inline-draft'
import { inlineSizeWarning, launches, type Selection, type Source } from './protocol'

const agent = document.querySelector<HTMLSelectElement>('#agent')!
const files = document.getElementById('files')!
const notice = document.getElementById('notice')!
const heading = document.getElementById('workspace')!
const rows = document.querySelector<HTMLTemplateElement>('#file-row')!
const form = document.querySelector<HTMLTemplateElement>('#edit-form')!
const sections = document.querySelectorAll<HTMLButtonElement>('nav button')
const drafts = new Map<string, Draft>()
const receipts = new Map<string, string>()
const saveErrors = new Map<string, string>()
let workspaceKey: string | null = null
let sources: Source[] = []
let category = 'Instructions'
let opened: { button: HTMLButtonElement; editor: HTMLElement } | null = null
let scanGeneration = 0
let contextGeneration = 0

for (const name of launches) {
  agent.add(new Option(name, name))
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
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
        saving: false,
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
    if (!draft.saving) {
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
    status.textContent = [message, saveErrors.get(key), receipts.get(key)].filter(Boolean).join(' ')
  }
  area.setAttribute('aria-label', `Edit ${file.name}`)
  area.value = draft.text
  editor.querySelector('.destination')!.textContent = file.target
  discard.onclick = () => {
    saveErrors.delete(key)
    drafts.delete(key)
    const button = opened?.button
    collapse()
    if (sources.some((source) => source.target === file.target)) {
      button?.focus({ preventScroll: true })
    } else {
      listFiles()
    }
  }
  if (draft.readOnlyReason) {
    area.readOnly = true
    save.remove()
    discard.hidden = draft.text === draft.original
    showStatus()
    editor.querySelector('.hint')!.textContent = draft.readOnlyReason
    return
  }

  function update() {
    const dirty = draft.text !== draft.original
    const oversized = dirty && tooLarge(draft.text)
    area.readOnly = draft.saving
    save.disabled = draft.saving || !dirty || oversized
    discard.hidden = !dirty
    discard.disabled = draft.saving
    showStatus(draft.saving ? 'Saving…' : oversized ? inlineSizeWarning : draft.message)
  }
  area.oninput = () => {
    draft.text = draftText(draft.original, area.value)
    draft.message = ''
    if (draft.text !== draft.original) {
      drafts.set(key, draft)
    } else {
      drafts.delete(key)
    }
    update()
  }
  save.onclick = async () => {
    if (draft.saving || draft.text === draft.original || tooLarge(draft.text)) {
      return
    }
    draft.saving = true
    update()
    try {
      const saved = await orca.plugin.request('context.save', {
        ...selection,
        text: draft.text,
        digest: draft.digest
      })
      draft.original = saved.text
      draft.digest = saved.digest
      const receipt = `Check the previous file for edits from other apps before removing it. ${saved.recoveryPath}`
      receipts.set(key, receipt)
      saveErrors.delete(key)
      draft.message = 'Saved.'
      drafts.delete(key)
    } catch (error) {
      saveErrors.set(key, errorText(error))
    } finally {
      draft.saving = false
      if (area.isConnected) {
        update()
      } else if (opened?.editor.dataset.key === key) {
        showEditor(opened.editor, file, selection, key, draft)
      }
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
