// An agent started by hand in a terminal of the distro: hooks on, as after the user's OK, then wait until Orca has saved its session
import * as q from './lib.mjs'
const { log, sleep, js } = q, J = (x) => JSON.stringify(x)
export async function hooksOn() { log('agent hooks ' + J(await js(`const w=g().settings.agentStatusHooksEnabled;await g().updateSettings({agentStatusHooksEnabled:true});await zz(8000);return [w,g().settings.agentStatusHooksEnabled]`).catch(String))) }
export const saved = () => js(`return Object.entries(g().sleepingAgentSessionsByPaneKey||{}).map(([k,v])=>[k,v.agent,v.origin,v.state,v.worktreeId])`).catch(String)
export async function agentSaved() {
  let s = []; for (let i = 0; i < 20 && !(s = await saved()).length; i++) await sleep(1500)
  log('stand-in: ' + q.wsl('-d', 'qarun', '-u', 'root', '--', 'bash', '-c', 'tail -n 6 /opt/qa-agent/*.turns.log; ls -t /home/u/.claude/projects/*/*.jsonl; ls -la /home/u/.claude').slice(0, 1800))
  if (Array.isArray(s) && s.length) { log(`agent session saved by Orca's hooks ${J(s)}`); return s }
  const id = q.wsl('-d', 'qarun', '-u', 'root', '--', 'bash', '-c', 'ls -t /home/u/.claude/projects/*/*.jsonl | head -1').match(/([0-9a-f-]{36})\.jsonl/)?.[1] ?? '11111111-2222-4333-8444-555555555555'
  log('SEEDED: no hook came through, the session is given to the app by the script ' + J(await js(`const w=g().activeWorktreeId,t=g().activeTabId,l=g().terminalLayoutsByTabId?.[t],leaf=l?.activeLeafId??l?.root?.leafId;if(!leaf)return ['no pane',t,Object.keys(l??{})];const k=t+':'+leaf;g().recordAgentProviderSession(k,'claude',{key:'session_id',id:A.id},undefined,{tabId:t,worktreeId:w});await zz(3000);return [k]`, { id }).catch(String)))
  s = await saved(); log('asleep ' + J(s)); return s
}
