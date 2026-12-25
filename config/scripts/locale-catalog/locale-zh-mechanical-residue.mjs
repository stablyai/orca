// Machine-translation residue in Simplified Chinese that no reader would write by hand.
// Every rule here is a mechanical shape, never a judgement about word sense, so it can gate CI.

const HAN_RE = /[\u3400-\u9fff]/
const CJK_RUN = '[\u3400-\u9fff]+'

// Taiwan-only renderings that zh.json still carries next to the mainland term the rest of the
// catalog uses (登录 vs 登入, 流式传输 vs 串流, Windows vs 视窗). Simplified words that
// Taiwan also happens to share (像素, 服务器) are deliberately absent.
const TAIWAN_ONLY_TERMS = [
  '登入',
  '登出',
  '视窗',
  '远端',
  '档案',
  '程式',
  '软体',
  '硬体',
  '网路',
  '萤幕',
  '滑鼠',
  '伺服器',
  '资料库',
  '介面',
  '执行绪',
  '游标'
]

const PLACEHOLDER_RE = /\{\{[^}]*\}\}/g
// Only a real tag (name first), so a comparison such as `值 < 3 时` stays visible to the rules.
const MARKUP_RE = /<\/?[A-Za-z][^>]*>/g
// Stops at whitespace, quotes, CJK and full-width punctuation, so a URL followed by a comma, a
// closing quote or copy keeps the rest of the value.
const URL_RE = /(?:https?|orca):\/\/[^\s"'\u3000-\u303f\u3400-\u9fff\uff00-\uffef]+/g
const CODE_SPAN_RE = /`[^`]*`/g

// Code spans and markup go before URLs: a URL pass first swallows a closing backtick or quote, and the
// span then takes the prose after it, residue included. Tags are removed with nothing in their place,
// so punctuation that follows a closing tag still counts as following the Chinese before it.
/** Strips what is never prose, so rules only see the Chinese copy. */
export function readableZhCopy(value) {
  return value
    .replace(CODE_SPAN_RE, ' ')
    .replace(MARKUP_RE, '')
    .replace(PLACEHOLDER_RE, ' ')
    .replace(URL_RE, ' ')
}

function hasHan(copy) {
  return HAN_RE.test(copy)
}

// Straight quotes around a Latin identifier, path or command (".", "scripts", "gh auth login")
// mirror the English, which quotes them the same way; only quotes around Chinese are residue.
const LATIN_QUOTED_RE = /"[^"\u3400-\u9fff]*"/g

export const ZH_RESIDUE_RULES = [
  {
    id: 'half-width-punctuation-after-cjk',
    message: 'Half-width punctuation directly after Chinese; use the full-width form.',
    find: (copy) => [...copy.matchAll(new RegExp(`${CJK_RUN}([,:;!?])`, 'g'))].map((m) => m[0])
  },
  {
    id: 'straight-quotes-in-cjk',
    message: 'Straight quotes inside Chinese copy; use “ ” or 「 」.',
    find: (copy) => {
      const prose = copy.replace(LATIN_QUOTED_RE, ' ')
      return /"/.test(prose) ? [...prose.matchAll(/"[^"]*"?/g)].map((m) => m[0]) : []
    }
  },
  {
    id: 'formal-second-person',
    message: '您 where the catalog says 你; keep one register.',
    find: (copy) => [...copy.matchAll(/您/g)].map((m) => m[0])
  },
  {
    id: 'taiwan-only-term',
    message:
      'Taiwan-only rendering in zh.json; use the mainland term the rest of the catalog uses.',
    find: (copy) => TAIWAN_ONLY_TERMS.filter((term) => copy.includes(term))
  }
]

/** @returns {{ rule: string, evidence: string, message: string }[]} */
export function findZhResidue(value) {
  if (typeof value !== 'string' || !hasHan(value)) {
    return []
  }
  const copy = readableZhCopy(value)
  if (!hasHan(copy)) {
    return []
  }
  const hits = []
  for (const rule of ZH_RESIDUE_RULES) {
    for (const evidence of rule.find(copy)) {
      hits.push({ rule: rule.id, evidence, message: rule.message })
    }
  }
  return hits
}
