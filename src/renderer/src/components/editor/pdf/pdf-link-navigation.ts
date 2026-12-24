import type { PDFLinkService } from 'pdfjs-dist/web/pdf_viewer.mjs'

const NAVIGATION_ACTIONS = new Set([
  'GoBack',
  'GoForward',
  'NextPage',
  'PrevPage',
  'LastPage',
  'FirstPage'
])

export function observePdfLinkNavigation(
  service: InstanceType<typeof PDFLinkService>,
  onNavigate: () => void,
  isActive: () => boolean = () => true
): void {
  const notify = (): void => {
    if (isActive()) {
      onNavigate()
    }
  }
  const goToDestination = service.goToDestination.bind(service)
  const goToPage = service.goToPage.bind(service)
  const executeNamedAction = service.executeNamedAction.bind(service)
  service.goToDestination = (destination) => {
    notify()
    return goToDestination(destination)
  }
  service.goToPage = (page) => {
    notify()
    goToPage(page)
  }
  service.executeNamedAction = (action) => {
    if (NAVIGATION_ACTIONS.has(action)) {
      notify()
    }
    executeNamedAction(action)
  }
}
