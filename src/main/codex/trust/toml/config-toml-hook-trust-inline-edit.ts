import { parseTomlStringValue } from '../../configuration/toml/config-toml-line-scan'
import { escapeTomlBasicString } from '../../configuration/toml/config-toml-syntax'
import {
  getTomlLineSpanAt,
  parseInlineTableFields,
  type HookTrustDottedAssignment,
  type HookTrustInlineEntry,
  type HookTrustNonTableEntry,
  type InlineTableField
} from './config-toml-hook-trust-inline-scan'

export type HookTrustTextEdit = {
  start: number
  end: number
  text: string
}

export function isNonTableHookTrustDisabled(
  content: string,
  entries: readonly HookTrustNonTableEntry[]
): boolean {
  for (const entry of entries) {
    if (entry.kind === 'inline') {
      const fields = parseInlineTableFields(content.slice(entry.valueStart, entry.valueEnd))
      const enabledField = fields?.find(
        (field) => field.segments.length === 1 && field.segments[0] === 'enabled'
      )
      if (
        enabledField &&
        content
          .slice(
            entry.valueStart + enabledField.valueStart,
            entry.valueStart + enabledField.valueEnd
          )
          .trim() === 'false'
      ) {
        return true
      }
      continue
    }
    if (
      entry.property === 'enabled' &&
      content.slice(entry.valueStart, entry.valueEnd).trim() === 'false'
    ) {
      return true
    }
  }
  return false
}

export function buildNonTableHookTrustEdits(
  content: string,
  entries: readonly HookTrustNonTableEntry[],
  missingVariants: Set<string>,
  hash: string,
  enabled: boolean,
  formatKey: (key: string) => string,
  insertMissing: boolean
): HookTrustTextEdit[] {
  const edits: HookTrustTextEdit[] = []
  const inlineEntries = entries.filter(
    (entry): entry is HookTrustInlineEntry => entry.kind === 'inline'
  )
  const dottedAssignments = entries.filter(
    (entry): entry is HookTrustDottedAssignment => entry.kind === 'dotted'
  )

  for (const entry of inlineEntries) {
    missingVariants.delete(entry.key)
    const current = content.slice(entry.valueStart, entry.valueEnd)
    const updated = updateInlineHookTrustTable(current, hash, enabled)
    if (updated !== current) {
      edits.push({ start: entry.valueStart, end: entry.valueEnd, text: updated })
    }
  }

  for (const [spelling, group] of Map.groupBy(dottedAssignments, (assignment) => assignment.key)) {
    missingVariants.delete(spelling)
    edits.push(...buildDottedSpellingEdits(content, group, hash, enabled))
  }

  if (insertMissing && missingVariants.size > 0) {
    const hashValue = `"${escapeTomlBasicString(hash)}"`
    const anchorInline = inlineEntries.at(-1)
    if (anchorInline) {
      const text = [...missingVariants]
        .map(
          (variant) =>
            `${anchorInline.eol}${anchorInline.parentPrefix}${formatKey(variant)} = { enabled = ${enabled}, trusted_hash = ${hashValue} }`
        )
        .join('')
      edits.push({ start: anchorInline.statementEnd, end: anchorInline.statementEnd, text })
      missingVariants.clear()
    } else {
      const anchorDotted = dottedAssignments.at(-1)
      if (anchorDotted) {
        const text = [...missingVariants]
          .map((variant) => {
            const prefix = `${anchorDotted.parentPrefix}${formatKey(variant)}`
            return `${anchorDotted.eol}${prefix}.enabled = ${enabled}${anchorDotted.eol}${prefix}.trusted_hash = ${hashValue}`
          })
          .join('')
        edits.push({ start: anchorDotted.statementEnd, end: anchorDotted.statementEnd, text })
        missingVariants.clear()
      }
    }
  }

  return edits
}

function buildDottedSpellingEdits(
  content: string,
  assignments: readonly HookTrustDottedAssignment[],
  hash: string,
  enabled: boolean
): HookTrustTextEdit[] {
  const edits: HookTrustTextEdit[] = []
  const enabledValue = String(enabled)
  const hashValue = `"${escapeTomlBasicString(hash)}"`
  let sawEnabled = false
  let sawHash = false

  for (const assignment of assignments) {
    if (assignment.property === 'enabled') {
      sawEnabled = true
      if (content.slice(assignment.valueStart, assignment.valueEnd) !== enabledValue) {
        edits.push({ start: assignment.valueStart, end: assignment.valueEnd, text: enabledValue })
      }
    } else if (assignment.property === 'trusted_hash') {
      sawHash = true
      const parsed = parseTomlStringValue(content, assignment.valueStart)
      if (!parsed || parsed.end !== assignment.valueEnd || parsed.value !== hash) {
        edits.push({ start: assignment.valueStart, end: assignment.valueEnd, text: hashValue })
      }
    }
  }

  const last = assignments.at(-1)
  if (last && (!sawEnabled || !sawHash)) {
    const missingLines: string[] = []
    if (!sawEnabled) {
      missingLines.push(`${last.entryPrefix}.enabled = ${enabledValue}`)
    }
    if (!sawHash) {
      missingLines.push(`${last.entryPrefix}.trusted_hash = ${hashValue}`)
    }
    edits.push({
      start: last.statementEnd,
      end: last.statementEnd,
      text: `${last.eol}${missingLines.join(last.eol)}`
    })
  }

  return edits
}

function updateInlineHookTrustTable(
  inlineTableText: string,
  hash: string,
  enabled: boolean
): string {
  const enabledValue = String(enabled)
  const hashValue = `"${escapeTomlBasicString(hash)}"`
  const canonical = `{ enabled = ${enabledValue}, trusted_hash = ${hashValue} }`
  const fields = parseInlineTableFields(inlineTableText)
  if (!fields) {
    return canonical
  }

  const enabledFields = fields.filter((f) => f.segments.length === 1 && f.segments[0] === 'enabled')
  const hashFields = fields.filter(
    (f) => f.segments.length === 1 && f.segments[0] === 'trusted_hash'
  )
  if (enabledFields.length > 1 || hashFields.length > 1) {
    return canonical
  }

  const innerEdits: HookTrustTextEdit[] = []
  const enabledField = enabledFields[0]
  if (
    enabledField &&
    inlineTableText.slice(enabledField.valueStart, enabledField.valueEnd) !== enabledValue
  ) {
    innerEdits.push({
      start: enabledField.valueStart,
      end: enabledField.valueEnd,
      text: enabledValue
    })
  }

  const hashField = hashFields[0]
  if (hashField) {
    const parsed = parseTomlStringValue(inlineTableText, hashField.valueStart)
    if (!parsed || parsed.end !== hashField.valueEnd || parsed.value !== hash) {
      innerEdits.push({ start: hashField.valueStart, end: hashField.valueEnd, text: hashValue })
    }
  }

  const missingFields = [
    ...(enabledField ? [] : [`enabled = ${enabledValue}`]),
    ...(hashField ? [] : [`trusted_hash = ${hashValue}`])
  ]
  if (missingFields.length > 0) {
    if (fields.length === 0) {
      return `{ ${missingFields.join(', ')} }`
    }
    appendMissingInlineFields(inlineTableText, fields.at(-1)!, missingFields, innerEdits)
  }

  return innerEdits.length === 0 ? inlineTableText : applyTextEdits(inlineTableText, innerEdits)
}

function appendMissingInlineFields(
  inlineTableText: string,
  lastField: InlineTableField,
  missingFields: readonly string[],
  edits: HookTrustTextEdit[]
): void {
  const hasComma = lastField.commaIndex !== -1
  const lastLine = getTomlLineSpanAt(inlineTableText, lastField.valueEnd)
  if (inlineTableText.includes('\n') && lastLine.lineEndWithoutCr < inlineTableText.length - 1) {
    const eol = inlineTableText.includes('\r\n') ? '\r\n' : '\n'
    const lastLineStart = inlineTableText.lastIndexOf('\n', lastField.valueStart) + 1
    const indent = /^[ \t]*/.exec(inlineTableText.slice(lastLineStart))?.[0] ?? '  '
    const inserted = missingFields
      .map((field) => `${eol}${indent}${field}${hasComma ? ',' : ''}`)
      .join('')
    if (!hasComma && lastLine.lineEndWithoutCr === lastField.valueEnd) {
      edits.push({ start: lastField.valueEnd, end: lastField.valueEnd, text: `,${inserted}` })
      return
    }
    if (!hasComma) {
      edits.push({ start: lastField.valueEnd, end: lastField.valueEnd, text: ',' })
    }
    edits.push({ start: lastLine.lineEndWithoutCr, end: lastLine.lineEndWithoutCr, text: inserted })
    return
  }
  if (hasComma) {
    edits.push({
      start: lastField.commaIndex + 1,
      end: lastField.commaIndex + 1,
      text: ` ${missingFields.join(', ')}`
    })
    return
  }
  edits.push({
    start: lastField.valueEnd,
    end: lastField.valueEnd,
    text: `, ${missingFields.join(', ')}`
  })
}

function applyTextEdits(text: string, edits: readonly HookTrustTextEdit[]): string {
  const chunks: string[] = []
  let cursor = 0
  for (const edit of edits.toSorted(
    (left, right) => left.start - right.start || left.end - right.end
  )) {
    chunks.push(text.slice(cursor, edit.start), edit.text)
    cursor = edit.end
  }
  chunks.push(text.slice(cursor))
  return chunks.join('')
}
