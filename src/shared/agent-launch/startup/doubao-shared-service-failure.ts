export const DOUBAO_SHARED_SERVICE_RECOVERY =
  'Doubao could not connect to its shared CLI service. When other Doubao CLI sessions finish, close them on that host and retry.'

export function isDoubaoSharedServiceFailure(text: string | undefined): boolean {
  return /^[ \t]*(?:error:[ \t]*)?(?:service_unavailable\b|无法启动主任务)/im.test(text ?? '')
}

export function isDoubaoSharedServiceStartFailure(
  agentName: string | undefined,
  text: string | undefined
): boolean {
  return agentName?.toLowerCase() === 'doubao' && isDoubaoSharedServiceFailure(text)
}
