import { launches, type Selection, type Source } from './protocol'

const agent = document.querySelector<HTMLSelectElement>('#agent')!
const files = document.getElementById('files')!
const notice = document.getElementById('notice')!
const rows = document.querySelector<HTMLTemplateElement>('#file-row')!
const form = document.querySelector<HTMLTemplateElement>('#edit-form')!
const sections = document.querySelectorAll<HTMLButtonElement>('nav button')
type Draft = {
  original: string
  text: string
  digest: string
  saving: boolean
  message: string
  readOnlyReason?: string
}
const drafts = new Map<string, Draft>()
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
  try {
    const result = await orca.plugin.request('context.open', {
      ...selection,
      hasDraft: drafts.has(key)
    })
    if (opened !== row) {
      return
    }
    let draft = drafts.get(key)
    if (!draft) {
      if (result.kind === 'tab') {
        opened = null
        return
      }
      draft = {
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
    button.setAttribute('aria-expanded', 'true')
    editor.hidden = false
    showEditor(row.editor, file, selection, key, draft)
  } catch (error) {
    if (opened === row) {
      opened = null
      notice.textContent = errorText(error)
    }
  } finally {
    button.removeAttribute('aria-busy')
  }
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
  const status = editor.querySelector<HTMLElement>('.status')!
  area.setAttribute('aria-label', `Edit ${file.name}`)
  area.value = draft.text
  discard.onclick = () => {
    drafts.delete(key)
    const button = opened?.button
    collapse()
    button?.focus({ preventScroll: true })
  }
  if (draft.readOnlyReason) {
    area.readOnly = true
    save.remove()
    discard.hidden = draft.text === draft.original
    editor.querySelector('.hint')!.textContent = draft.readOnlyReason
    return
  }

  function update() {
    const dirty = draft.text !== draft.original
    area.readOnly = draft.saving
    save.disabled = draft.saving || !dirty
    discard.hidden = !dirty
    discard.disabled = draft.saving
    status.textContent = draft.saving ? 'Saving…' : draft.message
  }
  area.oninput = () => {
    draft.text =
      draft.original.includes('\r\n') && !/(?<!\r)\n/.test(draft.original)
        ? area.value.replaceAll('\n', '\r\n')
        : area.value
    draft.message = ''
    if (draft.text !== draft.original) {
      drafts.set(key, draft)
    } else {
      drafts.delete(key)
    }
    update()
  }
  save.onclick = async () => {
    if (draft.saving || draft.text === draft.original) {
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
      draft.message = `Saved. Check the previous file for edits from other apps before removing it. ${saved.recoveryPath}`
      drafts.delete(key)
    } catch (error) {
      draft.message = errorText(error)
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

function listFiles() {
  collapse()
  const fragment = document.createDocumentFragment()
  const seen = new Set<string>()
  for (const file of sources) {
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
    button.title = file.entry
    contents.querySelector('.name')!.textContent = file.name
    contents.querySelector('.scope')!.textContent =
      file.scope === 'User' ? 'All workspaces' : 'This workspace'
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
  document.getElementById('workspace')!.textContent = context?.displayName || 'Context'
  try {
    const key = context ? await orca.plugin.request('context.current', {}) : null
    if (generation !== contextGeneration || (key === workspaceKey && (key || notice.textContent))) {
      return
    }
    workspaceKey = key
    void scan()
  } catch (error) {
    if (generation === contextGeneration) {
      workspaceKey = null
      ++scanGeneration
      sources = []
      listFiles()
      notice.textContent = errorText(error)
    }
  }
})
