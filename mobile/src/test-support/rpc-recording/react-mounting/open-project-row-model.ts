import type {
  DetailPayload,
  GitHubDetailPayload
} from '../../../tasks/mobile-tasks-provider-detail-types'

// The recorder mounts one open project row, so every row write and error lands in its detail.
export function stubOpenProjectRow(model: Record<string, unknown>): void {
  Object.assign(model, {
    isProjectRowOpen: () => true,
    reportProjectRowError: (_row: unknown, message: string) => {
      const setError = model.setProjectRowDetailError
      if (typeof setError === 'function') {
        setError(message)
      }
    },
    patchOpenProjectRowDetail: (
      _row: unknown,
      patch: (detail: GitHubDetailPayload) => GitHubDetailPayload
    ) => {
      const setDetail = model.setProjectRowDetail
      if (typeof setDetail === 'function') {
        setDetail((current: DetailPayload | null) =>
          current?.provider === 'github' ? patch(current) : current
        )
      }
    }
  })
}
