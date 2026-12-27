import { describe, expect, it } from 'vitest'
import { classifyGlabError } from './glab-error-classification'

describe('classifyGlabError', () => {
  it('classifies a rejected GitLab token as permission denied', () => {
    expect(classifyGlabError('glab: 401 Unauthorized (HTTP 401)')).toEqual({
      type: 'permission_denied',
      code: 'gitlab.issuePermissionDenied',
      message: "You don't have permission to edit this issue. Check your GitLab token scopes."
    })
  })
})
