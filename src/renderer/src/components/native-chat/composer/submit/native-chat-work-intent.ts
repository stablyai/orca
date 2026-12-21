const EXECUTE = /(?:执行|去做吧|做吧|开始做|开始执行|可以(?:的)?|没问题|直接做|请处理|帮我完成)/iu
const DISCUSS = /(?:我们聊聊|先讨论|讨论一下|想一想|可能性|你觉得|聊聊)/iu

export type NativeChatWorkIntent =
  | { kind: 'execute'; objective: string; title: string }
  | { kind: 'discuss' }
  | { kind: 'unknown' }

export function classifyNativeChatWorkIntent(text: string): NativeChatWorkIntent {
  const objective = text.trim().replace(/\s+/gu, ' ')
  if (!objective || DISCUSS.test(objective)) {
    return { kind: 'discuss' }
  }
  if (
    !EXECUTE.test(objective) ||
    objective.length < 6 ||
    /^(?:可以|没问题|做吧|执行吧)[。！!。]?$/u.test(objective)
  ) {
    return { kind: 'unknown' }
  }
  const title = objective.length > 48 ? `${objective.slice(0, 48)}…` : objective
  return { kind: 'execute', objective, title }
}
