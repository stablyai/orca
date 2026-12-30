import { advancePreScannedPartialEscapeTail } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'

/* oxlint-disable no-control-regex -- VT commands and character widths must be checked on raw terminal input. */
// Inputs outside the measured single-cell set go to the stock engine before the write.
export const disallowed =
  /[^\x07-\x0a\x0d\x0f\x1b -~\u00a0-\u00ac\u00ae-\u02ff\u0370-\u0377\u037a-\u037f\u0384-\u038a\u038c\u038e-\u03a1\u03a3-\u0482\u048a-\u052f\u2010-\u2027\u2030-\u205e\u2070-\u2071\u2074-\u208e\u2090-\u209c\u20a0-\u20c0\u2100-\u218b\u2190-\u2319\u231c-\u2328\u232b-\u23e8\u23ed-\u23ef\u23f1-\u23f2\u23f4-\u2429\u2440-\u244a\u2460-\u25fc\u25ff-\u2613\u2616-\u262f\u2638-\u2647\u2654-\u267e\u2680-\u2689\u2690-\u2692\u2694-\u26a0\u26a2-\u26a9\u26ac-\u26bc\u26bf-\u26c3\u26c6-\u26cd\u26cf-\u26d3\u26d5-\u26e9\u26eb-\u26f1\u26f4\u26f6-\u26f9\u26fb-\u26fc\u26fe-\u2704\u2706-\u2709\u270c-\u2727\u2729-\u274b\u274d\u274f-\u2752\u2756\u2758-\u2794\u2798-\u27af\u27b1-\u27be\u27c0-\u2b1a\u2b1d-\u2b4f\u2b51-\u2b54\u2b56-\u2b73\u2b76-\u2b95\u2b97-\u2bff\ue000-\uf8ff]/
const complex =
  /\x1b(?:\([^B]|[^78DH=>\x28\x5b\x5c\x5d]|\[[\x20-\x3f]*[\x00-\x1f\x7f]|[ -/]*[\x00-\x1f\x7f]|\[[?]?\d+;[\d;]*[hl])/
export function answerless(tail: string, s: string) {
  if (tail || (!s.includes('\x1b_') && !s.includes('\x1bP'))) {
    return s
  }
  const probe =
    /\x1b(?:P\+q(?:[a-fA-F0-9]{2}){1,32}|_Gi=\d{1,8},s=1,v=1,a=q,t=d,f=24;[a-zA-Z0-9+/]{4})\x1b\\/g
  let end = 0,
    count = 0,
    out = ''
  for (const m of s.matchAll(probe)) {
    if (++count > 4) {
      return s
    }
    const head = s.slice(end, m.index)
    if (advancePreScannedPartialEscapeTail('', head)) {
      return s
    }
    out += `${head}\x0f`
    end = m.index + m[0].length
  }
  return out + s.slice(end)
}
export function reject(tail: string, s: string) {
  if (disallowed.test(s)) {
    return 'width'
  }
  const input = tail ? tail + s : s
  if (complex.test(input)) {
    return 'control'
  }
  // Stock owns link markers, including eviction and dense pages.
  if (input.includes('\x1b]') && /\x1b\]0*8;(?!;(?:\x07|\x1b\\))/.test(input)) {
    return 'hyperlink'
  }
  return ''
}

// A first fit can race the shell prompt. No saved pen, tab change, wrap or cursor motion is allowed.
const simplePrompt =
  /^(?:[\x20-\x7e]|\x1b\[\?(?:1034|2004)h|\x1b\](?:(?:[027];|3008;start=)[\x20-\x7e]*|133;A)(?:\x07|\x1b\\))*$/
export type PromptPhase = 'waiting' | 'prompt' | 'closed'
export function scanPrompt(phase: PromptPhase, data: string, tail: string): PromptPhase {
  if (!data.endsWith(tail)) {
    return 'closed'
  }
  const complete = data.slice(0, data.length - tail.length)
  if (!complete) {
    return phase
  }
  // Apple Bash can emit Readline's ignored meta-key mode before shell integration.
  if (
    phase === 'waiting' &&
    !complete.startsWith('\x1b]7;file://') &&
    !complete.startsWith('\x1b[?1034h')
  ) {
    return 'closed'
  }
  return simplePrompt.test(complete) ? 'prompt' : 'closed'
}

/* oxlint-enable no-control-regex */
