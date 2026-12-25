type SubmitButton = HTMLButtonElement | HTMLInputElement

const LABEL_LIMIT = 100

function labelText(element: Element): string {
  const label = element.getAttribute('aria-label')?.slice(0, LABEL_LIMIT).trim()
  if (label) {
    return label
  }
  const walker = element.ownerDocument.createTreeWalker(element)
  let text = ''
  for (let i = 0; i < 32 && text.length < LABEL_LIMIT; i++) {
    const node = walker.nextNode()
    if (!node) {
      break
    }
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.nodeValue?.slice(0, LABEL_LIMIT - text.length) ?? ''
    }
  }
  return text.trim()
}

function submitLabel(button: SubmitButton, root: Document | ShadowRoot): string {
  const ids = button.getAttribute('aria-labelledby')?.slice(0, 512).trim().split(/\s+/, 8)
  if (ids?.length) {
    const names = ids.map((id) => {
      const label = root.getElementById(id)
      return label ? labelText(label) : ''
    })
    const name = names.join(' ').trim()
    if (name) {
      return name
    }
  }
  let name = labelText(button)
  if (!name && button instanceof HTMLInputElement) {
    name = (button.type === 'image' ? button.alt : button.value).slice(0, LABEL_LIMIT)
  }
  return /[\p{L}\p{N}]/u.test(name) ? name : button.title
}

export function submitLabels(form: HTMLFormElement): string {
  const root = form.getRootNode()
  if (!(root instanceof Document || root instanceof ShadowRoot)) {
    return ''
  }
  const labels: string[] = []
  const scope = form.id ? root : form
  const buttons = scope.querySelectorAll<SubmitButton>(
    ':is(button, input[type="submit"], input[type="image"]):is([aria-label], [aria-labelledby], [title], [alt])'
  )
  for (const button of buttons) {
    if (button.form === form && (button.type === 'submit' || button.type === 'image')) {
      labels.push(submitLabel(button, root).slice(0, LABEL_LIMIT))
      if (labels.length === 30) {
        break
      }
    }
  }
  return labels.join('\n')
}
