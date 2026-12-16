// Pure assertion engine evaluating adapter-neutral ScenarioExpectations against AdapterObservations.
import type { AdapterObservation, ScenarioExpectation } from './contract'

function fail(message: string): never {
  throw new Error(message)
}

function assertSeamReceived(
  obs: AdapterObservation,
  exp: Extract<ScenarioExpectation, { kind: 'seam_received' }>
): void {
  const match = obs.seamMessages.find((msg) => {
    const textOk = exp.exactText
      ? msg.text === exp.textIncludes
      : msg.text.includes(exp.textIncludes)
    if (!textOk) {
      return false
    }
    if (exp.role !== undefined && msg.role !== exp.role) {
      return false
    }
    if (exp.hasImage && msg.images.length === 0) {
      return false
    }
    if (
      exp.teammateContextIncludes !== undefined &&
      !msg.teammateContext.some((line) => line.includes(exp.teammateContextIncludes!))
    ) {
      return false
    }
    if (exp.inTurn !== undefined && msg.inTurn !== exp.inTurn) {
      return false
    }
    if (exp.sameConversationAs !== undefined) {
      const ref = obs.seamMessages[exp.sameConversationAs]
      if (!ref || ref.externalId !== msg.externalId) {
        return false
      }
    }
    return true
  })
  if (!match) {
    fail(
      `Expected seam to receive message matching ${JSON.stringify(exp)}, saw ${JSON.stringify(obs.seamMessages)}`
    )
  }
}

function assertAnswersInOrder(obs: AdapterObservation, expectedTexts: readonly string[]): void {
  let cursor = -1
  for (const snippet of expectedTexts) {
    const found = obs.outboundAnswers.findIndex(
      (body, idx) => idx > cursor && body.includes(snippet)
    )
    if (found === -1) {
      fail(
        `Expected outbound answers in order ${JSON.stringify(expectedTexts)}, saw ${JSON.stringify(obs.outboundAnswers)}`
      )
    }
    cursor = found
  }
}

function assertExpectation(obs: AdapterObservation, exp: ScenarioExpectation): void {
  switch (exp.kind) {
    case 'seam_message_count':
      if (obs.seamMessages.length !== exp.count) {
        fail(
          `Expected ${exp.count} seam message(s), saw ${obs.seamMessages.length}: ${JSON.stringify(obs.seamMessages.map((m) => m.text))}`
        )
      }
      return
    case 'seam_received':
      assertSeamReceived(obs, exp)
      return
    case 'seam_received_before_download_released': {
      const started = obs.slowDownloadStarted.get(exp.downloadMessageId) === true
      const arrived = obs.textsBeforeDownloadRelease.get(exp.downloadMessageId) ?? []
      if (!started) {
        fail(`Expected slow download "${exp.downloadMessageId}" to start, but it never started`)
      }
      if (!arrived.some((text) => text.includes(exp.textIncludes))) {
        fail(
          `Expected text "${exp.textIncludes}" on seam before slow download "${exp.downloadMessageId}" finished, saw ${JSON.stringify(arrived)}`
        )
      }
      return
    }
    case 'seam_cancelled': {
      const n = obs.seamCancels.length
      if (exp.exactCount !== undefined && n !== exp.exactCount) {
        fail(`Expected exactly ${exp.exactCount} cancel(s), saw ${n}`)
      }
      if (exp.minCount !== undefined && n < exp.minCount) {
        fail(`Expected at least ${exp.minCount} cancel(s), saw ${n}`)
      }
      if (
        exp.requireTurnId !== undefined &&
        !obs.seamCancels.some((c) => c.turnId === exp.requireTurnId)
      ) {
        fail(
          `Expected seam.cancel with turnId=${exp.requireTurnId}, saw ${JSON.stringify(obs.seamCancels)}`
        )
      }
      return
    }
    case 'seam_prompt_answered': {
      const matching = obs.seamAnswers.filter(
        (a) => a.promptId === exp.promptId && a.optionId === exp.optionId
      )
      const want = exp.count ?? 1
      if (matching.length !== want) {
        fail(
          `Expected ${want} answer(s) for prompt "${exp.promptId}" option "${exp.optionId}", saw ${JSON.stringify(obs.seamAnswers)}`
        )
      }
      return
    }
    case 'seam_prompt_not_answered':
      if (obs.seamAnswers.some((a) => a.promptId === exp.promptId)) {
        fail(
          `Expected prompt "${exp.promptId}" not to be answered on seam, saw ${JSON.stringify(obs.seamAnswers)}`
        )
      }
      return
    case 'outbound_answer_count': {
      const matching =
        exp.contains !== undefined
          ? obs.outboundAnswers.filter((body) => body.includes(exp.contains!))
          : obs.outboundAnswers
      if (matching.length !== exp.count) {
        fail(
          `Expected ${exp.count} outbound answer(s)${exp.contains ? ` containing "${exp.contains}"` : ''}, saw ${matching.length}: ${JSON.stringify(obs.outboundAnswers)}`
        )
      }
      return
    }
    case 'outbound_files': {
      if (obs.outboundFiles.length !== exp.count) {
        fail(
          `Expected ${exp.count} outbound file(s), saw ${obs.outboundFiles.length}: ${JSON.stringify(obs.outboundFiles)}`
        )
      }
      if (exp.kinds) {
        const got = obs.outboundFiles.map((f) => f.kind)
        if (JSON.stringify(got) !== JSON.stringify(exp.kinds)) {
          fail(
            `Expected outbound file kinds ${JSON.stringify(exp.kinds)}, saw ${JSON.stringify(got)}`
          )
        }
      }
      return
    }
    case 'outbound_answers_in_order':
      assertAnswersInOrder(obs, exp.texts)
      return
    case 'outbound_long_answer_complete': {
      const combined = [...obs.outboundAnswers, ...obs.longAnswerPayloads].join('\n')
      if (!combined.includes(exp.endMarker)) {
        fail(
          `Expected full long answer containing "${exp.endMarker}" (split or attached), saw lengths ${JSON.stringify(obs.outboundAnswers.map((a) => a.length))}`
        )
      }
      return
    }
    case 'outbound_notice': {
      const matching = obs.notices.filter(
        (n) =>
          n.kind === exp.noticeKind &&
          (exp.contains === undefined || n.text.toLowerCase().includes(exp.contains.toLowerCase()))
      )
      if (exp.count !== undefined) {
        if (matching.length !== exp.count) {
          fail(
            `Expected ${exp.count} notice(s) of kind "${exp.noticeKind}", saw ${matching.length}: ${JSON.stringify(obs.notices)}`
          )
        }
      } else if (matching.length === 0) {
        fail(
          `Expected at least one notice of kind "${exp.noticeKind}"${exp.contains ? ` containing "${exp.contains}"` : ''}, saw ${JSON.stringify(obs.notices)}`
        )
      }
      return
    }
    case 'ack_reaction':
      if (obs.ackAddedCount < 1) {
        fail(`Expected ack reaction to be added, saw ackAddedCount=${obs.ackAddedCount}`)
      }
      if (exp.state === 'added_and_removed' && obs.ackRemovedCount < 1) {
        fail(
          `Expected ack reaction to be removed on settle, saw ackAddedCount=${obs.ackAddedCount}, ackRemovedCount=${obs.ackRemovedCount}`
        )
      }
      return
    case 'status_lifecycle':
      if (!obs.status.appeared) {
        fail('Expected live status message/card to appear')
      }
      if (
        exp.updatedWith !== undefined &&
        !obs.status.updates.some((u) => u.includes(exp.updatedWith!))
      ) {
        fail(
          `Expected live status to update with "${exp.updatedWith}", saw updates ${JSON.stringify(obs.status.updates)}`
        )
      }
      if (!obs.status.cleared) {
        fail('Expected live status message/card to be cleared or replaced by final answer')
      }
      return
    case 'no_orphan_status_after_restart':
      if (!obs.status.appeared) {
        fail('Expected pre-restart status message/card to appear before restart')
      }
      if (obs.status.orphansAfterRestart !== 0) {
        fail(
          `Expected 0 orphan status messages/cards after restart, saw ${obs.status.orphansAfterRestart}`
        )
      }
      return
    case 'prompt_card': {
      const card = obs.promptCards.get(exp.promptId)
      const count = card?.postedCount ?? 0
      if (count !== exp.postedCount) {
        fail(
          `Expected prompt card "${exp.promptId}" to be posted ${exp.postedCount} time(s), saw ${count}`
        )
      }
      if (exp.closed !== undefined && Boolean(card?.closed) !== exp.closed) {
        fail(
          `Expected prompt card "${exp.promptId}" closed=${String(exp.closed)}, saw closed=${String(card?.closed ?? false)}`
        )
      }
      return
    }
    case 'prompt_action_refused': {
      const card = obs.promptCards.get(exp.promptId)
      if (!card || card.refusedActionCount < 1) {
        fail(
          `Expected prompt action on "${exp.promptId}" to be refused, saw ${JSON.stringify(card)}`
        )
      }
      return
    }
    case 'prompt_typed_code_offered':
      if (!obs.typedPromptCodes.has(exp.promptId)) {
        fail(`Expected typed code prompt to be offered for "${exp.promptId}"`)
      }
      return
    case 'health_state':
      if (obs.health !== exp.state) {
        fail(`Expected adapter health "${exp.state}", saw "${obs.health}"`)
      }
      break
  }
}

export function evaluateExpectations(
  obs: AdapterObservation,
  expectations: readonly ScenarioExpectation[]
): void {
  for (const exp of expectations) {
    assertExpectation(obs, exp)
  }
}
