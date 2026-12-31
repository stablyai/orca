import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {createAccountSwitchController} from 'src/main/native-chat/agent-session-wire/recovery/structured-agent-session-account-switch-controller'
import {StructuredAgentSessionUsageLimitContinue} from 'src/main/native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue'
import {replyEndState} from 'src/main/external-conversations/external-conversation-turn-ends'
export async function slack(mode,schedule,log,ordinary){
const command=false
const provider='antigravity',scenario='same quota'
const agent=name=>JSON.parse(execFileSync(process.execPath,[join(process.env.SRF_DIR||process.cwd(),'standin.cjs'),provider,name,'held'],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},encoding:'utf8'}))
if(!ordinary)assert.equal(agent('A').limit,true)
  const workers = provider === 'claude' ? 10 : 1
  const ids = Array.from({ length: workers }, (_, i) => String(i))
  let now = 1_800_000_000_000
  const cut = {
    turnItemId: 't1',
    chain: 0,
    fence: 1,
    turnEndedAt: now,
    resetsAt: now + 3_600_000
  }
  const accountHome = {
    variable: provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'XDG_DATA_HOME',
    path: '/A'
  }
  let scheduled = schedule
  let pass = 0
  const saved = new Set<string>()
  const cursor = (id: string) => {
    const changed = saved.has(id)
    if (provider !== 'antigravity') {
      return changed ? 'new' : 'old'
    }
    return JSON.stringify({
      v: 1,
      auth: 'agy-login',
      model: changed ? 'gemini-flash' : 'gemini-pro'
    })
  }
  const moved: string[] = []
  const released: string[] = []
  const adapter: AutomaticSwitchAdapter = {
    provider: provider === 'opencode2' ? 'opencode' : provider,
    label: provider,
    after: () => 0,
    idle: () => scenario !== 'successive' || pass !== 1,
    stateKey: () => 'A',
    hasOtherAccount: () => true,
    switch: async ({ cuts, isCurrent, commitAtCut }) => {
      if (scenario !== 'successive') {
        saved.add(scenario === 'last' ? ids.at(-1)! : '0')
      }
      if (provider === 'antigravity' && !scheduled) {
        assert.equal(Boolean(cuts[0].commandsRunning),command)
      }
      const handled = cuts.filter(isCurrent)
      if (!handled.length) {
        return undefined
      }
      return commitAtCut(handled[0], async () => {
        moved.push(...handled.map((c) => c.id))
        return { ...handled[0], handled, movedTo: 'B' }
      })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter uses only the switch gates, record store and note writer in this fixture.
  const context = {
    now: () => now,
    sessions: new Set(ids),
    childWorkOpen: () => false,
    serialize: (_id: string, run: () => Promise<unknown>) => run(),
    conversation: async () => ({ journal: { appendItem: async () => {} } }),
    deps: {
      adapter: { usageLimitWork: () => ({ schedule: scheduled, command }) },
      store: {
        hostId: 'local',
        getConversation: () => ({ currentFence: 1 }),
        isSessionTabVisible: () => true,
        getRecord: (id: string) => ({
          provider,
          location: { executionHostId: 'local', workspaceId: 'w', wslDistro: null },
          lease: { runtimeFence: 1 },
          accountHome,
          launchedAccount: { fence: 1, accountHome },
          providerHandleChain: [
            {
              handle: {
                agent: provider,
                transport: provider === 'claude' ? 'claude-sdk' : 'acp',
                nativeId: id,
                resumeCursor: cursor(id)
              }
            }
          ]
        })
      },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isAccountSwitchingEnabled: () => true,
        isWorkspaceAsleep: () => false,
        automaticSwitchAdapters: new Map([[provider, adapter]])
      }
    }
  } as unknown as StructuredAgentSessionMutationContext
  const controller = createAccountSwitchController(
    context,
    context,
    async () => cut,
    (id) => {
      released.push(id)
    }
  )
  const waits = () =>
    ids.map((id) => {
      controller.holdsEnd(id, cut)
      return controller.awaitSwitch(id, cut.turnItemId)
    })
  const run = async () => {
    pass++
    const sweep = controller.begin(
      () => false,
      () => true
    )!
    ids.forEach((id) => sweep.collect(id, cut))
    if (scenario === 'successive') {
      saved.add(ids[pass])
    }
    await sweep.apply()
  }
const limit=new StructuredAgentSessionUsageLimitContinue({host:context.deps,now:context.now,readLoadedCut:async()=>cut,sessions:new Map([['0',{}]]),accountSwitch:controller})
controller.bind({running:()=>true,cancelling:()=>false,readCut:async()=>cut,onHold:()=>{}})
const r=createReportContinuationRig()
try{
 const body={kind:'message',role:'user',blocks:[{type:'text',text:'hello'}]}
    if (mode === 'event') {
      const event = { source: 'slack', event: 'message', occurredAt: NOW, conversation: THREAD }
      body.origin = 'automation-run'
      body.automationRun = {
        runId: 'run',
        trigger: 'event',
        instructionsLength: 5,
        automation: {
          id: 'auto',
          name: 'Watch',
          enabled: true,
          updatedAt: NOW,
          nextRunAt: NOW,
          dtstart: NOW,
          rrule: '',
          workspaceId: WORKTREE_ID,
          bot: { botId: 'agent-example' }
        },
        event: { ...event, source: 'slack' }
      }
      Object.assign(r.store, {
        getAutomationRunsSnapshot: () => [
          { id: 'run', chatSessionId: SESSION_ID, resultsTo: 'thread', trigger: 'event', event }
        ]
      })
      r.seam().adoptRun(
        THREAD,
        { worktreeId: WORKTREE_ID, sessionId: SESSION_ID, agent: 'antigravity', bot: LINK.bot },
        'Watch'
      )
    }
 const opener=r.admitMessage('owner',body)
 if(mode==='mirror'){
   r.setLinks([{...LINK,mirror:true,mirrorChosen:true}])
   r.mirror().admitted({workspaceId:WORKTREE_ID,sessionId:SESSION_ID,clientMessageId:'owner',body,joinsRunningTurn:false})
   for(let i=0;i<100&&r.link()?.mirrorPosts?.[opener.itemId]?.state!=='posted';i++)await new Promise(res=>setTimeout(res,10))
   assert.equal(r.link()?.mirrorPosts?.[opener.itemId]?.state,'posted')
 }
 r.startTurn(opener,NOW)
 if(ordinary==='quit'){
 const first=Promise.withResolvers()
 let reads=0
 setStructuredAgentSessionHost({usageLimitContinue:{noticeAt:()=>{reads++;return first.promise}}})
 await r.endTurn({turnItemId:'t1',opener,outcome:'failure',at:NOW+1000,usageLimit:true,assistantText:'half'})
 assert.equal(reads,1)
 assert.deepEqual(r.postedThreadReplies().turnEndedEvents,[])
 r.seam().flushSlackHolds()
 assert.deepEqual(r.postedThreadReplies().turnEndedMessages,['half'])
 first.resolve(undefined)
 await new Promise(resolve=>setImmediate(resolve))
 const events=r.postedThreadReplies().turnEndedEvents
 assert.equal(events.length,1)
 assert.equal(events[0].failure.category,'usage_limit')
 log('PASS Slack '+mode+' quit=first-read ends=1 prose=1 duplicates=0')
 return
 }
 if(ordinary==='partial'||ordinary==='pause'){
 const paused=ordinary==='pause'
 const a=agent('A')
 assert.equal(a.limit,true)
 const part=a.text+' first half https://example.test/pull/1'
 if(paused)setStructuredAgentSessionHost({usageLimitContinue:{noticeAt:async()=>RESETS_AT}})
 await r.endTurn({turnItemId:'t1',opener,outcome:'failure',at:NOW+1000,assistantText:part,usageLimit:true})
 const {turnEndedEvents:events,turnEndedMessages:messages}=r.postedThreadReplies()
 assert.equal(events.length,1)
 assert.equal(events[0].failure.category,'usage_limit')
 assert.deepEqual(messages,paused?[]:[part])
 if(paused){
 assert.equal(events[0].paused,true)
 assert.equal(events[0].failure.usageLimit.resetsAt,RESETS_AT)
 assert.equal(events[0].links,undefined)
 }
 log('PASS Slack '+mode+' limit='+ordinary+' ends=1 prose='+messages.length+' knownReset='+paused)
 return
 }
 if(ordinary){
 const blocked=ordinary==='blocked'
 r.setLinks([{...r.link(),...(blocked?{mirrorBlocked:'not_in_channel',mirrorPosts:{[opener.itemId]:{state:'failed',at:NOW,error:'not_in_channel'}}}:{muted:true})}])
 await r.endTurn({turnItemId:'t1',opener,outcome:'success',at:NOW+1000,assistantText:'answer'})
 if(blocked){
 assert.deepEqual(r.postedThreadReplies().turnEndedEvents,[])
 r.mirror().dismiss(SESSION_ID,opener.itemId)
 }
 assert.deepEqual(r.postedThreadReplies().turnEndedMessages,['answer'])
 log('PASS Slack mirror ordinary='+ordinary+' ends=1 prose=1 usage=0')
 return
 }
 const seen=[]
 setStructuredAgentSessionHost({usageLimitContinue:{noticeAt:async(_id,turn)=>{const n=await limit.noticeAt('0',turn);seen.push(n);return n}}})
 const flush=()=>new Promise(r=>setImmediate(r))
 await run()
 if(schedule){assert.deepEqual(moved,[]);now+=60001;await run()}
 else{
   assert.equal(controller.isSwitchedPending('0',cut),true)
   await controller.releaseSwitched('0',cut,'blocked')
   now+=60001
   await controller.releaseSwitched('0',cut,'blocked')
 }
 await r.endTurn({turnItemId:'t1',opener,outcome:'failure',at:NOW+1000,usageLimit:true})
 await flush()
 const quiet=()=>{
   assert.deepEqual(r.postedThreadReplies().turnEndedEvents,[])
   assert.deepEqual(r.postedThreadReplies().outboxAnswers,[])
   assert.deepEqual(readJournalConnectorReplies(r.journalDb).map(row=>row.fill),[])
 }
 quiet()
 {
   assert.deepEqual(seen,['held'])
   r.setDisposition('pending','t1')
   r.statusChanged()
   await flush()
   quiet()
   scheduled=false
   if(schedule)await run()
 }
 assert.deepEqual(moved,['0'])
 quiet()
 const reply=agent('B')
 assert.equal(reply.limit,false)
 controller.confirmContinued('0',cut)
 r.setDisposition('ended','t1')
 r.statusChanged()
 await flush()
 assert.equal(seen.at(-1),'moved')
 const c=await usageLimitContinueMutation({sessionId:SESSION_ID,cut:{turnItemId:'t1',resetsAt:RESETS_AT},at:NOW+1100,expectedRuntimeFence:1})
 const next=r.admitMessage(c.envelope.clientOperationId,c.body,{origin:'host',continuesTurnItemId:c.usageLimitContinuationOfTurnItemId})
 setStructuredAgentSessionHost(null)
 r.startTurn(next,NOW+1200)
 await r.endTurn({turnItemId:'t2',opener:next,outcome:'success',at:NOW+1500,assistantText:reply.text})
 assert.deepEqual(r.postedThreadReplies().turnEndedEvents.filter(e=>e.failure),[])
 const events=r.postedThreadReplies().turnEndedEvents
 assert.equal(events.length,1)
 if(mode==='mirror')assert.equal(events[0].mirror,true);else assert.equal(events[0].origin,'delivery')
 assert.equal(events[0].stopReason,'success')
 assert.deepEqual(r.postedThreadReplies().turnEndedMessages,['answer B'])
 assert.deepEqual(r.postedThreadReplies().outboxAnswers,[])
 log('PASS Slack '+mode+' hold='+(schedule?'schedule':'open-work')+' quiet=true ends=1 prose='+'1'+' usage=0')
}finally{setStructuredAgentSessionHost(null);r.cleanup()}
}
import {readJournalConnectorReplies} from 'src/main/native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import {setStructuredAgentSessionHost} from 'src/main/native-chat/agent-session-wire/host/structured-agent-session-registry'
import {usageLimitContinueMutation} from 'src/main/native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-message'
import {WORKTREE_ID,LINK,NOW,SESSION_ID,THREAD,RESETS_AT} from 'src/main/external-conversations/external-conversation-report-continuation.test-fixture'
import {createReportContinuationRig} from 'src/main/external-conversations/external-conversation-report-continuation-rig.test-fixture'
