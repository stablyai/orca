function applyDialogueRedaction(words: string): string {
  return words
    .replace(
      /-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?-----END [^\n]*PRIVATE KEY-----/g,
      '[REDACTED]'
    )
    .replace(
      /\b(?:authorization|api[_ -]?key|token|password|secret|cookie)\s*[:=][^\r\n]*/gi,
      '[REDACTED]'
    )
    .replace(/hv[sb]\.[A-Za-z0-9._-]{16,}/g, '[REDACTED]')
    .replace(/\b(?:sk|pk)-[A-Za-z0-9._-]{20,}/g, '[REDACTED]')
    .replace(
      /\b(?:plane_api_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}\b|glpat-[A-Za-z0-9_-]{16,})/g,
      '[REDACTED]'
    )
    .replace(
      new RegExp(
        String.raw`(?<![A-Za-z0-9])(?:[A-Za-z0-9]+[_.-])*(?:token|secret|password|passwd|pat|api[_.-]?key|unseal[_.-]?key)(?:[_.-][A-Za-z0-9]+)*"?[\s\p{White_Space}${String.fromCodePoint(28, 29, 30, 31)}]*[:=][^\r\n]*`,
        'giu'
      ),
      '[REDACTED]'
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, '[REDACTED]')
    .replace(/\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/\b[^\s@]+@[^\s@]+\.[a-z]{2,}\b/gi, '[REDACTED]')
    .replace(/(?:\+82[- .]?)?\b01[016789][- .]?\d{3,4}[- .]?\d{4}\b/g, '[REDACTED]')
    .replace(/\b\d{6}-[1-8]\d{6}\b/g, '[REDACTED]')
}

export function isRedactedDialogueText(text: string): boolean {
  return text.isWellFormed() && !text.includes('\0') && applyDialogueRedaction(text) === text
}

export function redactDialogueText(words: string): string {
  // Do not transform an invalid source and accidentally create a credential-shaped token.
  if (!words.isWellFormed() || words.includes('\0')) {
    throw new Error('Full dialogue snapshot unavailable: invalid visible text.')
  }
  const redacted = applyDialogueRedaction(words)
  if (!isRedactedDialogueText(redacted)) {
    throw new Error(
      'Full dialogue snapshot unavailable: visible text did not reach a redaction fixed point.'
    )
  }
  return redacted
}
