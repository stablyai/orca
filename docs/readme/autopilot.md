# Autopilot in a local native chat

Open **Autopilot** above an idle structured chat in a worktree or bot workspace. Enter a self-contained task with its constraints. Review the proposed stages and first model, then choose **Run with Autopilot**. Ordinary composer sends stay manual. The panel needs a connected session and a host model listing. It does not launch a provisional chat, run on a phone or SSH host, or handle bot automation and mail.

## Choosing a model

- **Tier ceiling** limits every automatic pick, including fallback. Lite, Standard and Flagship are editable rankings. Autopilot infers starting ranks from catalog descriptions and reasoning capabilities, with Standard for unknowns. Inspect **Adjust model tiers** before starting. A rank does not guarantee a price or a particular quality.
- **Auto** favors a high tier for planning, Standard for implementation and Lite for checks or a direct response. Summary prefers the first model. A preference takes precedence within the ceiling until estimated spend reaches 70% of budget. After that, the lowest eligible tier wins. Reasoning effort is requested only when the listing supports the corresponding level.
- A short routine request takes one turn. Longer briefs and implementation keywords suggest a plan followed by implementation, optional verification and a summary. Check the preview before starting. The classifier runs locally and makes no provider request. The last check (or implementation with verification off) also summarizes when it runs on the initial model and no summary model was explicitly selected. The preview lists responsibilities, so two of them can share a turn.
- Only agents in the initial pool with a usable current listing qualify. A missing choice falls back **before** sending. An ambiguous or failed dispatch stops the sequence. Check the journal and working files before starting over.

## Consent and control

Other agents are off by default. Opting in lets the listed agents operate in the same workspace under normal host permissions. The boundary is the Orca agent, which can itself route to different services. Bot Home stays on its current agent because changing agents there would change bot defaults. Use a separate bot chat for cross-agent work. A switch affects the active chat. Autopilot never saves launch preferences.

A worker already running under a bot does not by itself authorize this panel to hand it a new task. Worker starts bind a caller, run and dispatch and snapshot coordinator permissions. Following up can steer a live worker or reopen a finished one. The chat panel has no task-scoped grant tying a worker to this brief or exclusive write ownership. It never impersonates a coordinator or dispatches a worker. See the [start checks](../../src/main/runtime/rpc/methods/orchestration/worker/worker-start-method.ts), [permission mapping](../../src/main/runtime/rpc/methods/orchestration/worker/start/worker-chat-permission.ts) and [follow-up logic](../../src/main/runtime/rpc/methods/orchestration/messaging/worker-follow-up.ts).

Each phase goes through normal send admission and approval. Only a successful turn belonging to the expected submission can advance. A final PLAN, CHANGES or TESTS line (up to 900 characters) supplies the next phase with a compact result. Missing, truncated or malformed results stop the sequence. These are model reports, not independent proof of correct changes. Phase instructions do not sandbox tools.

The reserved self-contained prompt prefix suppresses transcript handoff, stopped history and unrelated automation results for Autopilot turns. A later ordinary message follows normal chat behavior and can deliver pending history to the current agent. Start a fresh chat if earlier conversation must stay private. The brief and extracted lines remain visible in the journal. Workspace instructions, tools and the agent's own existing context still apply. Do not enter secrets. Use a fresh chat to isolate unrelated earlier work.

**Take over** prevents the next phase. Use the chat's **Stop** to interrupt current work. A queued message already admitted by the host must be removed from the queue. Closing the panel or unmounting the chat loses the in-memory sequence. There is no background recovery or automatic retry.

## Budget and measurement

The limit gates the next send. It cannot interrupt provider execution or cap a bill. Each completed stage counts the larger of the latest reported response usage (including cache tokens) and an estimate from the outgoing text and visible assistant text at three UTF-8 bytes per token. Missing or late usage, tool traffic and hidden context can cause undercounting. A dash means no response accounting was available.

## Synthetic comparison

Both strategies receive the same initial history and task. The simple answer is exactly `12`. The parser task must preserve the API, reject malformed input, run three checks and deliver identical plan, file, test and summary text. The fixture asserts byte-identical concatenated replies. It simulates successful work and cannot establish that models would actually produce equally good code.

The fixed single call is a strong baseline. The fixed four-call case requests the same steps with short follow-ups in one continuing chat. Autopilot either keeps model A or changes agents A → B → C → A. The latter assumes a fresh provider session on **every** switch, including return. Continuing requests read all previous visible input and output again. Every case starts with either zero history or 24,000 ASCII bytes. This models visible context, not cache billing. If an agent restores its session or summarizes history, those assumptions change.

| Strategy                       | Calls | New prompt bytes | Reply bytes | Total bytes, empty / long | Estimated tokens, empty / long |
| ------------------------------ | ----: | ---------------: | ----------: | ------------------------: | -----------------------------: |
| Simple fixed                   |     1 |               37 |           2 |               39 / 24,039 |                     14 / 8,014 |
| Simple automatic               |     1 |               80 |           2 |               82 / 24,082 |                     28 / 8,028 |
| Parser fixed once              |     1 |              128 |         168 |              296 / 24,296 |                     99 / 8,099 |
| Parser fixed in stages         |     4 |              194 |         168 |            1,111 / 97,111 |                   374 / 32,374 |
| Parser automatic A only        |     3 |            1,144 |         168 |            2,536 / 74,536 |                   848 / 24,848 |
| Parser automatic A → B → C → A |     4 |            1,659 |         168 |            1,827 / 25,827 |                    613 / 8,613 |

New prompt bytes include the brief, routing instructions, reserved prefix, JSON, repeated constraints and handoffs. Reply bytes include marker lines. Total bytes add modeled history reads. Count UTF-8 bytes and round up each input and output separately at three bytes per token. UI text never sent to the model costs zero here. There is no classifier call. Hidden instructions, tool traffic, tokenization, provider caching and prices are unknown. **Neither automatic case beats fixed single-turn completion here.** Only when compared with repeated full-history reads can the shorter handoffs offset the extra instructions.

On the same samples before this change (`d6534bca`), simple routing sent 228 prompt bytes and both staged routes sent 2,020. The new direct request retains the 43-byte host privacy marker. Checks on the same consecutive model omit the older plan while keeping the original constraints and change references. A switch still carries all compact facts.

### Reproduce without a provider

From the repository root run the following in a shell with Node and the workspace dependencies installed. It calls the production policy and completion parser with synthetic journal events.

```sh
pnpm exec tsx -e "$(cat <<'TS'
import assert from 'node:assert/strict'
import { phases, route, result } from './src/renderer/src/components/native-chat/autopilot/route'
const simple='What is 7 + 5? Reply with the number.'
const task='Refactor parser.ts. Preserve parse(input), reject malformed input, run three tests and report the plan, file, tests and outcome.'
const output=['PLAN: preserve parse(input); guard invalid input.\n','CHANGES: parser.ts adds the guard.\n','TESTS: 3 passed including malformed input.\n','API unchanged. Guard added and verified.']
const pool=['A','B','C'].map((agent,i)=>({agent,model:agent,label:agent,key:agent,tier:2-i,efforts:[]}))
function auto(brief,choices,preferred={}){
 let run={brief,origin:'A',pool:choices,policy:{ceiling:2,cross:true,verify:true,limit:100000,preferred,ranks:{}},spent:0,facts:{},phases:phases(brief,true)}
 const calls=[]
 while(run.phases.length){
  const pick=route(run,choices)
  assert(pick && calls.length<4 && pick.text.includes(brief))
  const i=calls.length
  const response=brief===simple?'12':pick.remaining.length?output[i]:output.slice(i).join('')
  const turn={itemId:'t',turn:{userItemId:'orca:x',state:'completed',outcome:'success'}}
  const rows=[{turnScope:{kind:'turn',turnItemId:'t'},body:{kind:'message',role:'assistant',blocks:[{type:'text',text:response}]}}]
  const outcome=result(turn,'x',rows,pick.stage,!pick.remaining.length)
  assert(outcome)
  if(i===0) {
   assert.equal(result({...turn,turn:{...turn.turn,outcome:'cancellation'}},'x',rows,pick.stage),null)
   assert.equal(route({...run,spent:99999},choices),null)
  }
  if(i && !pick.remaining.length) assert.equal(result({...turn,turn:{...turn.turn,outcome:'failure'}},'x',rows,pick.stage,true),null)
  calls.push([pick.chosen.agent,pick.text,response])
  run={...run,previous:pick.chosen.key,first:run.first??pick.chosen.key,spent:run.spent+pick.estimate+outcome.outputEstimate,phases:pick.remaining,facts:{...run.facts,[pick.stage]:outcome.fact}}
 }
 return calls
}
const direct=auto(simple,pool.slice(0,1))
const cross=auto(task,pool)
const same=auto(task,pool.slice(0,1))
assert.equal(direct.length,1)
assert.equal(Buffer.byteLength(direct[0][1])-Buffer.byteLength(simple),43)
assert.equal(same.length,3)

assert.equal(auto(task,pool.slice(0,1),{Summarize:'A'}).length,4)
assert.equal(cross.map(c=>c[0]).join(''),'ABCA')
assert(cross[3][1].includes('parser.ts adds the guard')&&cross[3][1].includes('3 passed including malformed input'))
assert(!same[2][1].includes('guard invalid input.'))
const fixed=[task+' Plan only.','Implement the plan once.','Verify without edits.','Summarize.'].map((p,i)=>['A',p,output[i]])
const cases={simpleFixed:[['A',simple,'12']],direct,fixedOne:[['A',task,output.join('')]],fixed,same,cross}
for(const [name,calls] of Object.entries(cases)){
 assert.equal(calls.map(c=>c[2]).join(''),calls[0][1].includes(simple)?'12':output.join(''))
 for(const size of [0,24000]){
  let context='prior note. '.repeat(size/12)
  let prompts=0,outputs=0,inputs=0,estimate=0
  for(const [i,[agent,prompt,response]] of calls.entries()){
   if(i && agent!==calls[i-1][0])context=''
   assert(!prompt.includes('prior note.'))
   const input=Buffer.byteLength(context+prompt)
   const out=Buffer.byteLength(response)
   prompts+=Buffer.byteLength(prompt)
   outputs+=out
   inputs+=input
   estimate+=Math.ceil(input/3)+Math.ceil(out/3)
   context+=prompt+response
  }
  console.log(name,size,calls.length,prompts,outputs,inputs,inputs+outputs,estimate)
 }
}
TS
)"
```

Columns are case, initial bytes, calls, new prompt bytes, reply bytes, modeled input bytes, total bytes and estimated tokens.
