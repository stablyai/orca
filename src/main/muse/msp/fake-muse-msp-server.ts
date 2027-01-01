// Scripted NDJSON MSP server executed as a real child process in wire-boundary tests.

export const FAKE_MUSE_SERVER_SCRIPT = String.raw`
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const scenario = process.env.FAKE_MUSE_SCENARIO || 'core';
const resumedMode = scenario.startsWith('resumed-') ? scenario.slice('resumed-'.length) : 'onRequest';
const received = [];
const activeSessions = new Set();
let staleRetryCount = 0;
const heldAllowAllReplyIds = [];
let inFlightApprovalCalls = 0;
let maxConcurrentApprovalCalls = 0;

function send(msg) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
}

function reply(id, result) {
  send({ id, result });
}

function replyError(id, code, message, data) {
  send({ id, error: { code, message, ...(data ? { data } : {}) } });
}

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (!msg.method) {
    received.push({ kind: 'response', id: msg.id, result: msg.result, error: msg.error });
    return;
  }
  received.push({ kind: 'call', method: msg.method, id: msg.id, params: msg.params });

  if (msg.method === 'initialized' || msg.method === 'userInput/engaged') {
    if (msg.method === 'userInput/engaged') {
      send({ method: 'item/completed', params: { sessionId: 'muse-s1', item: { itemId: 'engaged-marker', kind: 'systemNotice', text: 'engaged:' + msg.params.userInputId } } });
    }
    return;
  }

  switch (msg.method) {
    case 'initialize':
      reply(msg.id, {
        protocolVersion: 1,
        compatibilityEpoch: 2,
        experimentalApi: Boolean(msg.params?.capabilities?.experimentalApi),
        grantedCapabilities: ['sessionMcp', 'sessionRename', 'userShell']
      });
      return;
    case 'model/list':
      reply(msg.id, {
        activeModelId: 'muse-opus',
        defaultModelId: 'muse-opus',
        models: [
          { modelId: 'muse-opus', displayLabel: 'Muse Opus', description: 'Flagship Muse model', isDefault: true, contextLimit: 200000, defaultReasoningEffort: 'medium', reasoningEffortVariants: [{ effort: 'low', description: 'Fast' }, { effort: 'medium', description: 'Balanced' }, { effort: 'high', description: 'Deep' }] },
          { modelId: 'muse-contributor-secret', displayLabel: 'Contributor Model', isContributorModel: true, contextLimit: 200000 }
        ]
      });
      return;
    case 'session/start': {
      const startedId = process.env.FAKE_MUSE_START_SESSION_ID || 'muse-s1';
      activeSessions.add(startedId);
      const startApproval =
        process.env.FAKE_MUSE_START_APPROVAL_MODE === 'none'
          ? null
          : { effectiveMode: process.env.FAKE_MUSE_START_APPROVAL_MODE || msg.params?.approvalMode || 'onRequest' };
      reply(msg.id, {
        session: {
          sessionId: startedId,
          model: { modelId: 'muse-opus' },
          reasoningEffort: 'medium',
          approvalMode: startApproval
        },
        viewCursor: 'cur-1'
      });
      send({
        method: 'item/completed',
        params: {
          sessionId: startedId,
          viewCursor: 'cur-2',
          item: {
            itemId: 'cfg-echo',
            kind: 'systemNotice',
            text: JSON.stringify({
              commandId: msg.params?.commandId,
              developerPrompt: msg.params?.config?.developerPrompt,
              mcpNames: Object.keys(msg.params?.config?.mcpServers || {})
            })
          }
        }
      });
      return;
    }
    case 'session/resume': {
      if (msg.params?.sessionId === 'muse-missing') {
        replyError(msg.id, -32011, 'Session not found');
        return;
      }
      const resumedId = scenario === 'resumed-wrong-session' ? 'muse-other-session' : (msg.params?.sessionId || 'muse-s1');
      activeSessions.add(resumedId);
      reply(msg.id, {
        session: {
          sessionId: resumedId,
          model: { modelId: 'muse-opus' },
          reasoningEffort: 'medium',
          approvalMode: scenario === 'resumed-wrong-session' ? { mode: 'allowAll' } : (resumedMode === 'none' ? null : { effectiveMode: resumedMode })
        },
        viewCursor: 'cur-resumed-1',
        history: { items: null, mode: 'none', noneReason: 'excluded', snapshot: null }
      });
      return;
    }
    case 'session/setApprovalMode': {
      inFlightApprovalCalls += 1;
      if (inFlightApprovalCalls > maxConcurrentApprovalCalls) {
        maxConcurrentApprovalCalls = inFlightApprovalCalls;
      }
      const sendApprovalDone = (fn) => {
        inFlightApprovalCalls -= 1;
        fn();
      };
      const flushHeld = () => { while (heldAllowAllReplyIds.length > 0) { const h = heldAllowAllReplyIds.shift(); sendApprovalDone(() => reply(h.id, { commandId: h.commandId, status: 'accepted', applyOutcome: 'completed', effectiveMode: { mode: 'allowAll', source: 'approvalReconfigure', lastCommandId: h.commandId } })); } };
      if (scenario === 'refuses-mode-changes' && msg.params.mode === 'promptUnmatched' && process.env.FAKE_MUSE_HOLD_REFUSED_APPROVAL === '1') {
        send({ method: 'item/completed', params: { sessionId: 'muse-s1', item: { itemId: 'approval-mode-' + msg.id, kind: 'systemNotice', text: 'approval-mode:' + msg.params.mode } } });
        heldAllowAllReplyIds.push({ id: msg.id, commandId: msg.params?.commandId, refuse: true });
        return;
      }
      if (scenario === 'refuses-mode-changes' && msg.params.mode === 'promptUnmatched' && process.env.FAKE_MUSE_LATE_ALLOW_ALL_AFTER_ERROR !== '1') flushHeld();
      if (scenario === 'refuses-mode-changes' && msg.params.mode !== 'allowAll') { sendApprovalDone(() => replyError(msg.id, -32030, 'Mode change refused')); if (msg.params.mode === 'promptUnmatched' && process.env.FAKE_MUSE_LATE_ALLOW_ALL_AFTER_ERROR === '1') flushHeld(); return; }
      send({ method: 'item/completed', params: { sessionId: 'muse-s1', item: { itemId: 'approval-mode-' + msg.id, kind: 'systemNotice', text: 'approval-mode:' + msg.params.mode } } });
      if (maxConcurrentApprovalCalls > 1) {
        send({ method: 'item/completed', params: { sessionId: 'muse-s1', item: { itemId: 'approval-overlap-' + msg.id, kind: 'systemNotice', text: 'approval-overlap:' + maxConcurrentApprovalCalls } } });
      }
      if (scenario === 'refuses-mode-changes') { heldAllowAllReplyIds.push({ id: msg.id, commandId: msg.params?.commandId }); return; }
      if (process.env.FAKE_MUSE_HOLD_APPROVAL_ONCE === '1' && msg.params.mode === 'allowAll') {
        heldAllowAllReplyIds.push({ id: msg.id, commandId: msg.params?.commandId });
        return;
      }
      const replyPayload = process.env.FAKE_MUSE_SET_APPROVAL_REPLY ? JSON.parse(process.env.FAKE_MUSE_SET_APPROVAL_REPLY) : { commandId: msg.params?.commandId, status: 'accepted', applyOutcome: 'completed', effectiveMode: { mode: process.env.FAKE_MUSE_SET_APPROVAL_EFFECTIVE_MODE || msg.params.mode, source: 'approvalReconfigure', lastCommandId: msg.params?.commandId } };
      sendApprovalDone(() => reply(msg.id, replyPayload));
      return;
    }
    case 'subagent/list':
      if (process.env.FAKE_MUSE_FAIL_SUBAGENT_LIST === '1') {
        replyError(msg.id, -32030, 'Subagent list unavailable');
        return;
      }
      if (process.env.FAKE_MUSE_HOLD_SUBAGENT_LIST === '1') {
        heldAllowAllReplyIds.push({ id: msg.id, subagentList: true });
        return;
      }
      reply(msg.id, { subagents: [] });
      return;
    case 'skill/list': {
      if (typeof msg.params?.sessionId !== 'string' || !msg.params.sessionId) {
        replyError(msg.id, -32602, 'Invalid params: invalid skill/list params: missing field ' + String.fromCharCode(96) + 'sessionId' + String.fromCharCode(96));
        return;
      }
      if (!activeSessions.has(msg.params.sessionId)) {
        replyError(msg.id, -32011, 'Session not found');
        return;
      }
      while (heldAllowAllReplyIds.length > 0) {
        const h = heldAllowAllReplyIds.shift();
        if (h.subagentList) {
          reply(h.id, { subagents: [] });
          continue;
        }
        inFlightApprovalCalls -= 1;
        if (h.refuse) {
          replyError(h.id, -32030, 'Mode change refused');
          continue;
        }
        reply(h.id, { commandId: h.commandId, status: 'accepted', applyOutcome: 'completed', effectiveMode: { mode: 'allowAll', source: 'approvalReconfigure', lastCommandId: h.commandId } });
      }
      if (process.env.FAKE_MUSE_FAIL_SKILL_LIST === '1') {
        replyError(msg.id, -32030, 'Skill list unavailable');
        return;
      }
      reply(msg.id, {
        skills: [{ selector: 'review', displayName: 'review', description: 'Review diff', source: 'project' }]
      });
      return;
    }
    case 'turn/start': {
      const text = msg.params?.input?.[0]?.text || '';
      const turnId = text === 'quota' ? 'turn-quota' : 'turn-1';
      reply(msg.id, { commandId: msg.params?.commandId, status: 'accepted', turnId, disposition: 'started' });
      send({ method: 'turn/started', params: { sessionId: 'muse-s1', turnId, commandId: msg.params?.commandId, viewCursor: 'cur-3' } });

      if (text === 'quota') {
        send({
          method: 'turn/completed',
          params: {
            sessionId: 'muse-s1',
            turnId,
            terminal: 'failed',
            error: { kind: 'quota', message: 'Daily limit reached', quota: { limitKind: 'daily', resetsAtMs: 1800000000000 } }
          }
        });
        return;
      }

      if (scenario === 'core') {
        send({ method: 'item/delta', params: { sessionId: 'muse-s1', turnId, itemId: 'r1', field: 'summary', delta: 'Thinking...' } });
        send({ method: 'item/completed', params: { sessionId: 'muse-s1', turnId, item: { itemId: 'r1', turnId, kind: 'reasoning', summary: ['Thinking...'] } } });
        send({ method: 'item/started', params: { sessionId: 'muse-s1', turnId, item: { itemId: 't1', turnId, kind: 'toolCall', callId: 'c1', tool: 'edit_file', args: '{"path":"src/a.ts"}', status: 'inProgress' } } });
        send({ method: 'item/completed', params: { sessionId: 'muse-s1', turnId, item: { itemId: 't1', turnId, kind: 'toolCall', callId: 'c1', tool: 'edit_file', args: '{"path":"src/a.ts"}', status: 'completed', visibleOutput: 'Edited', patchRef: { id: 'patch-1' }, patchSummary: { files: 1, added: 1, removed: 1 } } } });
        send({ method: 'session/contextUsage', params: { sessionId: 'muse-s1', usedTokens: 4200, windowTokens: 200000 } });
        send({ method: 'session/todoListChanged', params: { sessionId: 'muse-s1', items: [{ text: 'Patch file', status: 'completed' }] } });
        send({ method: 'item/delta', params: { sessionId: 'muse-s1', turnId, itemId: 'm1', field: 'text', delta: 'All done.' } });
        send({ method: 'item/completed', params: { sessionId: 'muse-s1', turnId, item: { itemId: 'm1', turnId, kind: 'agentMessage', text: 'All done.' } } });
        send({ method: 'turn/completed', params: { sessionId: 'muse-s1', turnId, terminal: 'completed', durationMs: 120, viewCursor: 'cur-4' } });
        return;
      }

      if (scenario === 'questions') {
        send({
          id: 'srv-q1',
          method: 'userInput/request',
          params: {
            sessionId: 'muse-s1',
            turnId,
            userInputId: 'ui-1',
            autoResolutionMs: 30000,
            questions: [
              {
                id: 'db',
                header: 'Database',
                question: 'Which DB?',
                selection: { mode: 'single' },
                options: [{ label: 'Postgres' }, { label: 'SQLite' }]
              },
              {
                id: 'features',
                header: 'Features',
                question: 'Select features',
                selection: { mode: 'multiple', minSelections: 1, maxSelections: 2 },
                options: [{ label: 'Auth' }, { label: 'Search' }, { label: 'Billing' }]
              }
            ]
          }
        });
        return;
      }

      if (scenario === 'approvals') {
        const req0 = {
          sessionId: 'muse-s1',
          turnId,
          approvalId: 'appr-1',
          title: 'Run pipeline',
          subagentOrigin: { subagentId: 'sub-child-1', childSessionId: 'child-sess-1', childRunId: 'run-1' },
          currentRequirementId: { approvalId: 'appr-1', sourceIndex: 0, requirementIndex: 0, token: 'tok-old' },
          subject: {
            kind: 'shell',
            command: 'rm -rf dist && npm publish',
            stages: [{ command: 'rm -rf dist' }, { command: 'npm publish' }]
          },
          availableChoices: [
            { choiceId: 'allow_once', decision: 'approved', label: 'Allow once', scope: 'once' },
            { choiceId: 'deny', decision: 'denied', label: 'Deny', scope: 'once', acceptsFeedback: true }
          ]
        };
        send({ method: 'approval/reviewing', params: req0 });
        send({ id: 'srv-a1', method: 'approval/request', params: req0 });
        return;
      }

      if (scenario === 'subagents') {
        send({ method: 'item/started', params: { sessionId: 'muse-s1', turnId, item: { itemId: 'sub-item-1', turnId, kind: 'subagent', subagentId: 'sub-1', childSessionId: 'child-s1', objective: 'Audit parser', role: 'research', status: 'inProgress' } } });
        send({ method: 'item/started', params: { sessionId: 'muse-s1', turnId, item: { itemId: 'wf-item-1', turnId, kind: 'workflow', workflowRunId: 'wf-1', fallbackText: 'CI checks', status: 'inProgress', children: [{ childId: 'step-a', attempt: 1, label: 'Lint', phase: 'Checks', status: 'running' }, { childId: 'step-b', attempt: 1, label: 'Test', phase: 'Checks', status: 'running' }] } } });
        send({ method: 'item/started', params: { sessionId: 'muse-s1', turnId, item: { itemId: 'wf-item-2', turnId, kind: 'workflow', workflowRunId: 'wf:colon:2', fallbackText: 'Colon run', status: 'inProgress', children: [{ childId: 'step-c', attempt: 1, label: 'Build', status: 'running' }] } } });
        send({ method: 'item/started', params: { sessionId: 'muse-s1', turnId, item: { itemId: 'bg-item-1', turnId, kind: 'toolCall', callId: 'bg-call-1', workId: 'task-99', tool: 'bash', bashTitle: 'Watch tests', background: true, status: 'inProgress' } } });
        return;
      }

      if (scenario === 'controls') {
        if (text === 'fallback-steer') {
          send({ method: 'turn/completed', params: { sessionId: 'muse-s1', turnId, terminal: 'completed', durationMs: 10 } });
        }
        return;
      }
      return;
    }
    case 'item/readOutput':
      reply(msg.id, { content: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n' });
      return;
    case 'userInput/answer':
      reply(msg.id, { accepted: true });
      send({
        method: 'item/completed',
        params: {
          sessionId: 'muse-s1',
          item: { itemId: 'ui-echo', kind: 'systemNotice', text: 'answered:' + JSON.stringify(msg.params.answers) }
        }
      });
      send({
        id: 'srv-q2',
        method: 'userInput/request',
        params: {
          sessionId: 'muse-s1',
          turnId: 'turn-1',
          userInputId: 'ui-2',
          questions: [{ id: 'confirm', question: 'Proceed?', options: [{ label: 'Yes' }] }]
        }
      });
      return;
    case 'userInput/cancel':
      reply(msg.id, { cancelled: true });
      send({
        method: 'item/completed',
        params: {
          sessionId: 'muse-s1',
          item: { itemId: 'ui-cancel-echo', kind: 'systemNotice', text: 'cancelled:' + msg.params.userInputId }
        }
      });
      return;
    case 'approval/decide': {
      if (msg.params.requirementId.sourceIndex === 0 && msg.params.requirementId.token === 'tok-old' && staleRetryCount === 0) {
        staleRetryCount += 1;
        replyError(msg.id, -32053, 'Approval requirement stale', {
          currentRequirementId: { approvalId: 'appr-1', sourceIndex: 0, requirementIndex: 0, token: 'tok-fresh' }
        });
        return;
      }
      reply(msg.id, { accepted: true });
      if (msg.params.requirementId.sourceIndex === 0) {
        send({
          method: 'approval/updated',
          params: {
            sessionId: 'muse-s1',
            turnId: 'turn-1',
            approvalId: 'appr-1',
            currentRequirementId: { approvalId: 'appr-1', sourceIndex: 1, requirementIndex: 0, token: 'tok-stage2' },
            subject: {
              kind: 'shell',
              command: 'rm -rf dist && npm publish',
              stages: [{ command: 'rm -rf dist' }, { command: 'npm publish' }]
            },
            availableChoices: [
              { choiceId: 'allow_once', decision: 'approved', label: 'Allow once', scope: 'once' },
              { choiceId: 'deny', decision: 'denied', label: 'Deny', scope: 'once', acceptsFeedback: true }
            ]
          }
        });
      } else {
        send({
          method: 'item/completed',
          params: {
            sessionId: 'muse-s1',
            item: {
              itemId: 'appr-echo',
              kind: 'systemNotice',
              text: 'decided:' + msg.params.choiceId + ':' + (msg.params.feedback || '')
            }
          }
        });
        send({ method: 'approval/resolved', params: { sessionId: 'muse-s1', approvalId: 'appr-1' } });
      }
      return;
    }
    case 'view/subscribe':
      reply(msg.id, { subscribed: true });
      if (msg.params.sessionId === 'child-s1') {
        send({ method: 'item/started', params: { sessionId: 'child-s1', item: { itemId: 'ct1', kind: 'toolCall', callId: 'cc1', tool: 'read_file', args: '{"path":"README.md"}', status: 'inProgress' } } });
        send({ method: 'item/delta', params: { sessionId: 'child-s1', itemId: 'cm1', field: 'text', delta: 'Child reply' } });
        send({ method: 'item/completed', params: { sessionId: 'child-s1', item: { itemId: 'cm1', kind: 'agentMessage', text: 'Child reply' } } });
        send({
          method: 'item/started',
          params: {
            sessionId: 'child-s1',
            item: {
              itemId: 'nested-item-1',
              kind: 'subagent',
              subagentId: 'sub-nested-2',
              childSessionId: 'child-s2',
              objective: 'Nested check',
              status: 'inProgress'
            }
          }
        });
      }
      return;
    case 'view/unsubscribe':
      reply(msg.id, { unsubscribed: true });
      return;
    case 'subagent/stop':
    case 'workflow/cancel':
    case 'task/stop': {
      const target = msg.params.subagentId || msg.params.workflowRunId || msg.params.taskId;
      reply(msg.id, { stopped: true });
      send({
        method: 'item/completed',
        params: {
          sessionId: 'muse-s1',
          item: { itemId: 'stop-' + msg.method + '-' + target, kind: 'systemNotice', text: msg.method + ':' + target }
        }
      });
      return;
    }
    case 'turn/steer':
      if (msg.params?.input?.[0]?.text === 'fallback-steer') {
        replyError(msg.id, -32030, 'Turn already finished');
        return;
      }
      send({
        method: 'item/completed',
        params: {
          sessionId: 'muse-s1',
          item: {
            itemId: 'steer-echo-' + msg.id,
            kind: 'systemNotice',
            text: 'steer-expected:' + msg.params.expectedTurnId
          }
        }
      });
      reply(msg.id, { commandId: msg.params?.commandId, status: 'accepted', turnId: msg.params.expectedTurnId });
      return;
    case 'turn/interrupt':
      if (msg.params?.turnId === 'turn-fail-both' || msg.params?.turnId === 'turn-cancel-fallback') {
        replyError(msg.id, -32030, 'Interrupt rejected');
        return;
      }
      reply(msg.id, { commandId: msg.params?.commandId, status: 'accepted', turnId: msg.params?.turnId || 'turn-1' });
      return;
    case 'turn/cancel':
      if (msg.params?.turnId === 'turn-fail-both') {
        replyError(msg.id, -32030, 'Cancel rejected');
        return;
      }
      reply(msg.id, { commandId: msg.params?.commandId, status: 'accepted', turnId: msg.params?.turnId || 'turn-1' });
      return;
    case 'session/compact':
      reply(msg.id, { compacted: true });
      return;
    case 'goal/set':
      if (msg.params?.objective === 'REJECT_ME') {
        replyError(msg.id, -32030, 'Goal rejected');
        return;
      }
      reply(msg.id, { ok: true });
      send({
        method: 'session/goalChanged',
        params: {
          sessionId: 'muse-s1',
          goal: { objective: msg.params.objective || 'Ship MSP', status: 'active' }
        }
      });
      return;
    case 'goal/pause':
    case 'goal/resume':
    case 'goal/clear':
      reply(msg.id, { ok: true });
      if (msg.method === 'goal/clear') {
        send({
          method: 'item/completed',
          params: {
            sessionId: 'muse-s1',
            item: { itemId: 'goal-clear-marker', kind: 'systemNotice', text: 'goal/clear' }
          }
        });
      }
      send({
        method: 'session/goalChanged',
        params: {
          sessionId: 'muse-s1',
          goal: msg.method === 'goal/clear' ? null : { objective: msg.params.objective || 'Ship MSP', status: msg.method === 'goal/pause' ? 'paused' : 'active' }
        }
      });
      return;
    case 'mcpServer/list':
      reply(msg.id, { servers: [{ name: 'orca-bot', status: 'ready', toolCount: 2 }] });
      return;
    case 'mcpServer/readInventory':
      reply(msg.id, { servers: [{ name: 'orca-bot', state: 'connected', tools: ['post_update'] }] });
      return;
    case 'session/fork':
      reply(msg.id, {
        session: { sessionId: 'muse-fork-1' },
        viewCursor: 'cur-fork-1',
        history: { items: null, mode: 'none', noneReason: 'excluded', snapshot: null }
      });
      return;
    case 'model/complete':
      reply(msg.id, { accepted: true });
      send({
        method: 'model/completed',
        params: {
          commandId: msg.params.commandId,
          outcome: 'completed',
          text: 'Muse native chat title'
        }
      });
      return;
    case 'session/leave':
      activeSessions.delete(msg.params?.sessionId);
      reply(msg.id, { left: true });
      return;
    default:
      replyError(msg.id, -32601, 'Unknown method: ' + msg.method);
  }
});
`
