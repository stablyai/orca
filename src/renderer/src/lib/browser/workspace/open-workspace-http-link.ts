import type { WorkspaceHttpLinkBrowserOpener } from '../navigation/http-link-destinations'

export const openWorkspaceHttpLink: WorkspaceHttpLinkBrowserOpener = async (request) => {
  const { openWorkspaceBrowserTab, openWorkspaceBrowserTabForLink } =
    await import('./workspace-browser-tab-open')
  if (request.linkContext) {
    const outcome = await openWorkspaceBrowserTabForLink({
      ...request,
      linkContext: request.linkContext
    })
    if (
      outcome.status === 'failed' ||
      (outcome.status === 'refused' && !request.linkContext.linkIntent?.targetGroupId)
    ) {
      const { intentPresentation, openFailure } =
        await import('./workspace-browser-tab-presentation')
      throw openFailure(
        intentPresentation(request.intent, request.url).error,
        `link open ${outcome.status}`,
        undefined,
        outcome.status === 'refused'
          ? { kind: 'link-blocked' }
          : outcome.status === 'failed' && outcome.cause === 'client-create-rejected'
            ? { kind: 'host-error', stage: 'create', code: 'client_create_rejected' }
            : null
      )
    }
    if (
      request.linkContext.linkIntent?.targetGroupId &&
      (outcome.status === 'refused' || outcome.status === 'unsupported')
    ) {
      const { showLinkOpenInGroupRefusedToast } =
        await import('@/components/terminal-pane/links/files/terminal-file-open-in-group-toast')
      showLinkOpenInGroupRefusedToast()
    }
    return outcome.status === 'opened' ? outcome.result.browserPageId : null
  }
  return openWorkspaceBrowserTab(request)
}
