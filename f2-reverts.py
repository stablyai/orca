#!/usr/bin/env python3
"""Fail-on-revert probes for the F2 corrective. Usage: corrective-reverts.py <name> (edits the worktree)."""
import sys

J = 'src/main/native-chat/agent-session-journal/'
W = 'src/main/native-chat/agent-session-wire/'
AR = J + 'journal-domain-applied-rejection.ts'


def edit(path, old, new):
    s = open(path).read()
    assert old in s, (path, old)
    open(path, 'w').write(s.replace(old, new, 1))


def r_waiting():
    edit(AR, "if (!linkedCard || handOff === 'waiting') {", "if (!linkedCard) {")


def r_ignored():
    edit(J + 'journal-domain-dispatch.ts', "  result.cursor = nextCursor\n",
         "  result.cursor = nextCursor\n  if (input.state === 'rejected') {\n"
         "    result.appliedRejection ??= {\n      clientMessageId: input.clientMessageId,\n"
         "      opening: input.openingSend ?? input.clientMessageId\n    }\n  }\n")


def r_no_e1():
    edit(AR, "  const opening = input.openingSend ?? clientMessageId", "  const opening = clientMessageId")


def r_e1_waiting():
    edit(AR, "    original.queuedMessageId === card.messageId &&\n    queuedHandOffOutcome(original) === 'waiting'",
         "    original.queuedMessageId === card.messageId")


def r_e1_card():
    edit(AR, "    original.queuedMessageId === card.messageId &&\n", "")


def r_claim():
    edit(W + 'delivery/structured-agent-session-opening-notice.ts',
         "  if (current === binding) {\n    return current\n  }",
         "  if (current === binding) {\n    return current\n  }\n  return null")


def r_eager():
    edit(W + 'delivery/structured-agent-session-opening-notice.ts',
         "  return {\n    input: startedFor === undefined ? {} : { openingSend: startedFor },",
         "  if (child && startedFor !== undefined && generation !== null) {\n"
         "    adapter.releaseOpeningNotice?.(sessionId, child.fence, generation, startedFor)\n  }\n"
         "  return {\n    input: startedFor === undefined ? {} : { openingSend: startedFor },")


def r_command():
    edit(J + 'journal-domain-command-turn.ts', "    delete result.appliedRejection\n", "")
    edit(J + 'journal-sql-appends.ts',
         "    if ('failure' in result) {\n      throw restoreJournalSqlFailure(result.failure)\n    }\n    return appliedRejection ?? null",
         "    return appliedRejection ?? null")


def r_close():
    edit(W + 'delivery/structured-agent-session-opening-notice.ts',
         "  if (!current || current.close) {", "  if (!current) {")


getattr(sys.modules[__name__], 'r_' + sys.argv[1])()
