// Extract only explicit names, never infer authorization from a classification.
const projects = [
  ['OpenYards', /\b(?:oy|open[- ]?yards?)(?=\b|_)/i],
  ['Persistant', /\bpersistant\b/i],
  ['Yukie', /\byukie\b/i],
  ['个人理财', /理财|投资组合/]
] as const
const topics = [
  ['客户之声', /客[服户]之声|用户反馈/],
  ['商业化', /商业化|定价|变现|收费|pricing/i],
  ['研发', /研发|开发|前端|后端|代码|修复|调试/],
  ['产品设计', /产品设计|交互设计|原型/]
] as const

export function identify(
  text: string,
  knownProjects: string[] = []
): { project: string | null; topic: string | null; ambiguous: boolean } {
  const names = new Set<string>()
  for (const [project, pattern] of projects) {
    if (pattern.test(text)) {
      names.add(project)
    }
  }
  for (const name of knownProjects) {
    if (
      name.length >= 2 &&
      text.includes(name) &&
      !projects.some(([, pattern]) => pattern.test(name))
    ) {
      names.add(name)
    }
  }
  const explicit = text.match(
    /(?:^|\s)([A-Za-z][\w-]{2,32})\s*项目|项目[：:]\s*([A-Za-z][\w-]{2,32})\b/
  )
  const match = explicit?.[1] ?? explicit?.[2]
  if (match && !projects.some(([, pattern]) => pattern.test(match))) {
    names.add(match)
  }
  const ambiguous = names.size > 1
  return {
    project: ambiguous ? null : ([...names][0] ?? null),
    topic: ambiguous ? null : (topics.find(([, pattern]) => pattern.test(text))?.[0] ?? null),
    ambiguous
  }
}

export function intent(text: string) {
  if (/讨论|聊聊|先聊|想法|能不能|是否|假如|不要|暂不|先别|不用|[？?]/.test(text)) {
    return 'discuss'
  }
  if (/去做吧|开始(?:多代理并行)?推进|开始开发|执行吧|请执行|直接做|动手吧/.test(text)) {
    return 'request'
  }
  return 'unknown'
}

export function canonical(project: string, goal: string) {
  return (
    projects.some(([p]) => p === project) &&
    (goal === '项目推进' || topics.some(([t]) => t === goal))
  )
}
