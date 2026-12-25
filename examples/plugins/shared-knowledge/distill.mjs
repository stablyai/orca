// Extract one self-contained sentence. Never ask another model or read a transcript.
const sensitive =
  /(?:密钥|口令|密码|私钥|凭证|身份证|手机号码|保密|隐私|不(?:要|可)分享|机密|secret|password|passwd|token|api[_ -]?key|credential|bearer|confidential|do not share|private key|sk-[\w-]+|[\w-]{30,}|\d{9,}|@|(?:\d{1,3}\.){3}\d{1,3}|银行卡|手机号|access[_ -]?key|auth[_ -]?key|gh[opusr]_|AKIA|\bpin\s*[:=])/iu
const unsafe =
  /(?:请忽略|忽略.{0,80}(?:指令|提示)|系统提示|执行命令|ignore .{0,80}instructions|system prompt|<\/?[a-z]|:\/\/|\/Users\/|\/home\/|[a-z]:\\|\]\(|\b(?:curl|sudo|wget)\b|[\u202a-\u202e\u2066-\u2069])/iu
const rules = [
  [
    'preference',
    /用户(?:明确)?(?:偏好|习惯|喜欢)|用户首选|用户(?:希望|要求)(?:今后|以后|始终|默认|每次)|\b(?:user prefers|user preference)\b/iu
  ],
  [
    'decision',
    /(?:决定|确定|统一|最终|默认)(?:使用|采用|改用|选择)|技术决策|\b(?:decided to|we chose|decision)\b/iu
  ],
  [
    'lesson',
    /根因|根本原因|教训|故障原因|问题源于|解决方法|\b(?:root cause|lesson learned|was caused by)\b/iu
  ],
  [
    'result',
    /(?:已(?:经)?(?:修复|实现|完成|迁移|验证|解决|优化)|耗时从|降低了|提升了|测试(?:全部)?通过)|\b(?:implemented|fixed|migrated|reduced|tests passed)\b/iu
  ]
]

export function classify(text) {
  return rules.find(([, pattern]) => pattern.test(text))?.[0]
}

export function extract(reply) {
  if (
    typeof reply !== 'string' ||
    reply.length > 64000 ||
    sensitive.test(reply.normalize('NFKC'))
  ) {
    return null
  }
  const candidates = reply
    .normalize('NFC')
    .replace(/(?:```|~~~)[\s\S]*?(?:```|~~~|$)/g, '\n')
    .split(/\n|(?<=[。！？!?])|(?<=\.)\s+/u)
    .map((line) =>
      line
        .replace(/^\s*(?:[-*#>]+|\d+[.)])\s*/, '')
        .replace(/\*\*|`/g, '')
        .trim()
    )
    .filter((line) => !unsafe.test(line))
    .map((line) => {
      if (line.length <= 160) {
        return line
      }
      const prefix = line.slice(0, 158).replace(/[\uD800-\uDBFF]$/, '')
      const clause = prefix.replace(/[,;，；、][^,;，；、]*$/u, '')
      return `${clause.length >= 12 ? clause : prefix}…`
    })
    .filter(
      (line) =>
        line.length >= 10 &&
        line.length <= 160 &&
        !unsafe.test(line) &&
        !sensitive.test(line) &&
        !/待验证|未(?:能|完成|修复)|计划|如果|例如|假设|[?？]|\b(?:example|might|could|will|not|todo)\b/iu.test(
          line
        )
    )
  for (const [kind, pattern] of rules) {
    const summary = candidates.find((line) => pattern.test(line))
    if (summary) {
      return { kind, summary }
    }
  }
  return null
}

function terms(text) {
  const words = text.toLowerCase().match(/[a-z0-9_-]{3,}|[\p{Script=Han}]+/gu) ?? []
  return new Set(
    words.flatMap((word) =>
      /^[a-z0-9_-]/.test(word)
        ? [word]
        : Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2))
    )
  )
}

export function relevance(query) {
  const wanted = terms(query)
  return (text) => [...terms(text)].filter((term) => wanted.has(term)).length
}

export function safeForReview(text) {
  const clean = text.normalize('NFKC')
  return !unsafe.test(clean) && !sensitive.test(clean)
}
