import { check, itemPath, type NativeQuery } from './task-api.ts'
export function mutation(q: NativeQuery) {
  const { kind, number, action, fields: f } = q
  const path = itemPath(q.repo, kind, number)
  check((action === 'create') === !number, '事项编号与操作不匹配。')
  const pr = kind === 'pulls'
  const scope = pr ? 'repo-pr:rw' : 'repo-issue:rw'
  const plan = (method: string, suffix: string, body: object, permission = scope) => ({
    method,
    path: path + suffix,
    body,
    scope: permission
  })
  const field = (key: string, required = true) => {
    const v = f?.[key]
    check(typeof v === 'string' && (!required || v.trim()) && v.length <= 64000, `请填写 ${key}`)
    return v
  }
  if (action === 'create' || action === 'edit') {
    const title = field('title')
    check(title.length >= 2 && title.length <= 255, '标题长度应为 2–255。')
    const body = {
      title,
      body: field('body', false),
      ...(pr && action === 'create' ? { head: field('head'), base: field('base') } : {})
    }
    return plan(action === 'create' ? 'POST' : 'PATCH', '', body)
  }
  if (action === 'close' || action === 'reopen') {
    const closing = action === 'close'
    return plan('PATCH', '', {
      state: closing ? 'closed' : 'open',
      ...(pr ? {} : { state_reason: closing ? 'completed' : 'reopened' })
    })
  }
  if (action === 'comment') {
    return plan('POST', '/comments', { body: field('body') }, 'repo-notes:rw')
  }
  if (action === 'editComment') {
    const id = field('id')
    check(/^[1-9]\d{0,19}$/.test(id), '无效的评论编号。')
    return plan('PATCH', `/comments/${id}`, { body: field('body') }, 'repo-notes:rw')
  }
  if (action === 'removeReviewers' || action === 'addAssignees' || action === 'removeAssignees') {
    check(pr, '此操作需要合并请求。')
    const names = field('names')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
    check(names.length, '请填写用户名。')
    if (action === 'removeReviewers') {
      return plan('DELETE', '/reviewers', { reviewers: names })
    }
    return plan(action === 'addAssignees' ? 'POST' : 'DELETE', '/assignees', { assignees: names })
  }
  if (action === 'labels' || action === 'assignees' || action === 'reviewers') {
    check(action === 'labels' || (action === 'reviewers') === pr, '无效的指派类型。')
    const values = field('names', action === 'reviewers')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
    return plan(action === 'labels' ? 'PUT' : pr ? 'POST' : 'PATCH', `/${action}`, {
      [action]: values
    })
  }
  check(pr, '此操作需要合并请求。')
  if (action === 'lineReview') {
    const line = Number(field('line'))
    const side = field('side')
    check(
      Number.isSafeInteger(line) && line > 0 && ['left', 'right'].includes(side),
      '请核对行号和差异侧。'
    )
    return plan(
      'POST',
      '/reviews',
      {
        event: 'comment',
        comments: [
          {
            path: field('path'),
            subject_type: 'line',
            start_line: line,
            end_line: line,
            start_side: side,
            end_side: side,
            body: field('body')
          }
        ]
      },
      'repo-notes:rw'
    )
  }
  if (action === 'merge') {
    const style = field('merge_style')
    check(['merge', 'squash', 'rebase', 'fast_forward'].includes(style), '无效的合并方式。')
    return plan('PUT', '/merge', { merge_style: style, force: false })
  }
  check(action === 'review', '无效的操作。')
  const event = field('event')
  check(['approve', 'request_changes', 'comment'].includes(event), '无效的评审。')
  return plan(
    'POST',
    '/reviews',
    { body: field('body', event !== 'approve'), event },
    'repo-notes:rw'
  )
}
