// Push buttons stay live: they are links, and a reset only changes this view's copy.
const FORM_FIELD_SELECTOR =
  '.textWidgetAnnotation, .choiceWidgetAnnotation, .checkBox, .radioButton'

// Why inert, not AnnotationMode.ENABLE: that mode prints a password field's value as plain text.
export const handleAnnotationLayerRendered = (evt: {
  source: { annotationLayer?: { div?: HTMLElement | null } | null }
}): void => {
  for (const field of evt.source.annotationLayer?.div?.querySelectorAll(FORM_FIELD_SELECTOR) ??
    []) {
    field.setAttribute('inert', '')
  }
}
