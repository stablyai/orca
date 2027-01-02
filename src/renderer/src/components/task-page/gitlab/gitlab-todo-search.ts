import type { GitLabTodo } from '#shared/gitlab/gitlab-types'

export function filterGitLabTodos(todos: GitLabTodo[], search: string): GitLabTodo[] {
  const query = search.trim().toLowerCase()
  if (!query) {
    return todos
  }
  const reference = /^([#!])(\d+)$/.exec(query)
  if (reference) {
    const type = reference[1] === '#' ? 'Issue' : 'MergeRequest'
    const iid = Number(reference[2])
    return todos.filter((todo) => todo.targetType === type && todo.targetIid === iid)
  }
  return todos.filter(
    (todo) =>
      todo.targetTitle?.toLowerCase().includes(query) ||
      todo.projectPath.toLowerCase().includes(query) ||
      String(todo.targetIid ?? '').includes(query)
  )
}
