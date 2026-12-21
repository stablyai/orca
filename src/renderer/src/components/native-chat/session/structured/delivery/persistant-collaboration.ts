const mark = '【Persistant · 协作提示】'

// This only selects when to suggest a workflow. It must never be used as an
// execution approval, e.g. by a permission gate or an orchestration RPC.
const uncertain =
  /[?？吗么呢\n\r>`"'“”‘’「」『』《》]|聊|讨论|探讨|建议|解释|分析|评估|研究|考虑|可能|如果|假如|假设|比如|举例|示例|引用|翻译|复述|怎么|如何|是否|能否|暂|不(?!错)|别|先看|无需|无须|禁止|停止|取消|暂停|仅|只|单人|独自|自己做|等我|等下|等一|稍后|待会|稍等|确认后|之后|再说|\b(?:if|not|never|stop|wait|plan|discuss|example|only|maybe)\b/i
const directive =
  /^(?:(?:按(?:照)?(?:这个|此|刚才的|上面(?:的)?|之前的)方案)?(?:去做[吧啊]?|执行(?:吧|一下|$|[。！!，,\s]|这个|这项|该|第)|开始(?:多代理|并行|推进|实施|实现|开发|修复|重构|执行)|推进|实施|实现|修复|重构|(?:多代理(?:并行)?|并行)(?:推进|实施|执行|开发)))/
const preamble = /^(?:好[的啊]?|可以|对啊|没问题|那就|就|现在|请|直接|帮我|你|那)[，,。!！\s]*/
function isDirective(task: string) {
  // Allow an affirmative preface separated by commas before the instruction.
  if (/^(对[啊的]?|好[的啊]?|可以|没问题)[，,]/.test(task)) {
    task = task.split(/[，,]/).at(-1)?.trim() ?? task
  }
  for (let i = 0; i < 8 && preamble.test(task); i++) {
    task = task.replace(preamble, '')
  }
  return (
    directive.test(task) &&
    !/^(?:执行|实现|重构|修复|推进)(?:的|情况|步骤|流程|结果|方式|策略|方案|失败|进度|之后|时间|原理|过程|成功|完成|难度|思路|建议|问题|了)/.test(
      task
    )
  )
}
const hint =
  '遵守原授权。允许且可拆分时用 Orca 并行，负责人处理常规反馈。交付前独立复核，支持时用 --review-before-done，否则说明并验证。故障先排查。遇关键风险暂停相关任务，主会话以【决策】提问，其余继续。'

export function withCollaborationHint(text: string, context: () => string | null | false): string {
  const task = text.trim()
  if (
    task.length > 512 ||
    task.includes(mark) ||
    task.includes('--review-before-done') ||
    !isDirective(task) ||
    uncertain.test(task)
  ) {
    return text
  }
  const item = context()
  if (item === false) {
    return text
  }
  const reference = item ? `事项参考（可纠正） ${item}。` : ''
  return `${text}\n\n${mark}${reference}${hint}`
}
