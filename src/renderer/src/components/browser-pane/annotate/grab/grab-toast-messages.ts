import { GRAB_BUDGET } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { translate } from '@/i18n/i18n'

/** Toast copy for the grab picker's results. */
export const copiedGrabToastMessage = (): string =>
  translate(
    'auto.components.browser.pane.annotate.use.browser.page.grab.annotations.0c7b9b2b7a',
    'Copied'
  )
export const copiedElementsGrabToastMessage = (count: number): string =>
  translate('browser.grabToast.copiedElements', 'Copied {{count}} elements', {
    count,
    defaultValue_one: 'Copied'
  })
export const cutElementsGrabToastMessage = (count: number): string =>
  translate('browser.grabToast.cutElements', 'Cut {{count}} elements', {
    count,
    defaultValue_one: 'Cut'
  })
export const selectedElementsGrabToastMessage = (count: number): string =>
  translate('browser.grabToast.selectedElements', '{{count}} elements selected', {
    count,
    defaultValue_one: '1 element selected'
  })
export const removedElementGrabToastMessage = (): string =>
  translate('browser.grabToast.removedElement', 'Removed from selection')
export const selectionLimitGrabToastMessage = (): string =>
  translate('browser.grabToast.selectionLimit', 'Maximum {{max}} elements per selection', {
    max: GRAB_BUDGET.maxSelectedElements
  })
export const screenshottedGrabToastMessage = (): string =>
  translate(
    'auto.components.browser.pane.annotate.use.browser.page.grab.annotations.c937229f19',
    'Screenshotted'
  )
export const annotationAddedGrabToastMessage = (): string =>
  translate(
    'auto.components.browser.pane.annotate.use.browser.page.grab.annotations.1f5cb19034',
    'Annotation added'
  )
export const noScreenshotGrabToastMessage = (): string =>
  translate('browser.grabToast.noScreenshot', 'No screenshot available')
export const hoverReadFailedGrabToastMessage = (): string =>
  translate('browser.grabToast.hoverReadFailed', 'Could not read the hovered element')
export const noHoverGrabToastMessage = (): string =>
  translate('browser.grabToast.noHover', 'No element hovered')
export const copyFailedGrabToastMessage = (): string =>
  translate('browser.grabToast.copyFailed', "Couldn't copy")
