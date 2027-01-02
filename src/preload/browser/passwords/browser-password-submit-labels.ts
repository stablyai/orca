type SubmitButton = HTMLButtonElement | HTMLInputElement

const LABEL_LIMIT = 100
const BUTTON_LIMIT = 30
const LABEL_ATTRIBUTES = '[aria-label], [aria-labelledby], [title], [alt]'

function labelText(element: Element): string {
  const label = Element.prototype.getAttribute
    .call(element, 'aria-label')
    ?.slice(0, LABEL_LIMIT)
    .trim()
  if (label) {
    return label
  }
  const walker = document.createTreeWalker(element)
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
      return /[\p{L}\p{N}]/u.test(name) ? name : button.title || name
    }
  }
  let name = labelText(button)
  if (!name && button instanceof HTMLInputElement) {
    name = (button.type === 'image' ? button.alt : button.value).slice(0, LABEL_LIMIT)
  }
  return /[\p{L}\p{N}]/u.test(name) ? name : button.title
}

export function submitLabels(
  form: HTMLFormElement,
  inputs: readonly HTMLInputElement[],
  group: readonly HTMLInputElement[]
): string {
  const root = Node.prototype.getRootNode.call(form)
  if (!(root instanceof Document || root instanceof ShadowRoot)) {
    return ''
  }
  // A named field can shadow form.elements.
  const controls: HTMLFormControlsCollection = Reflect.get(
    HTMLFormElement.prototype,
    'elements',
    form
  )
  const id = Element.prototype.getAttribute.call(form, 'id')
  const inScope = (button: SubmitButton): boolean =>
    button.matches(LABEL_ATTRIBUTES) && (Boolean(id) || Node.prototype.contains.call(form, button))
  const buttons: SubmitButton[] = []
  for (let i = 0; buttons.length < BUTTON_LIMIT; i++) {
    const button = controls[i]
    if (!button) {
      break
    }
    if (
      (button instanceof HTMLButtonElement || button instanceof HTMLInputElement) &&
      button.type === 'submit' &&
      inScope(button)
    ) {
      buttons.push(button)
    }
  }
  // form.elements omits image buttons. Merge the two bounded lists in document order.
  const ordinary = buttons.length
  for (const input of id ? inputs : group) {
    if (input.type === 'image' && input.form === form && inScope(input)) {
      buttons.push(input)
      if (buttons.length === ordinary + BUTTON_LIMIT) {
        break
      }
    }
  }
  if (ordinary && buttons.length > ordinary) {
    buttons.sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING ? 1 : -1
    )
  }
  return buttons
    .slice(0, BUTTON_LIMIT)
    .map((button) => submitLabel(button, root).slice(0, LABEL_LIMIT))
    .join('\n')
}
