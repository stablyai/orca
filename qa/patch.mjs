// Test build only: points downloads at this machine, logs browser opens and the two sign-in counts.
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
const edit=(p,f)=>{if(!existsSync(p))return console.log('absent',p);const s=readFileSync(p,'utf8'),n=f(s);console.log(s===n?'UNCHANGED':'patched',p);writeFileSync(p,n)}
const log=(file,v)=>`void import('node:fs').then((f) => f.appendFileSync(process.env.QA_FOLDER + '/${file}', ${v} + '\\n'))`
edit('src/main/claude/managed-runtime/claude-managed-runtime.ts',s=>s.replace('https://downloads.claude.ai/claude-code-releases','http://127.0.0.1:9602/claude'))
edit('src/main/node-runtime/github-latest-release.ts',s=>s.replace('https://api.github.com/repos/${input.repo}/releases/latest','http://127.0.0.1:9602/codex/latest'))
edit('src/shared/agent-session/lifecycle/launch/agent-session-setup-commands.ts',s=>s.replaceAll('https://claude.ai/install','http://127.0.0.1:9602/claude-install').replaceAll('https://chatgpt.com/codex/install','http://127.0.0.1:9602/codex-install'))
edit('src/main/telemetry/client.ts',s=>s.replace(/(export function track<N extends events\.EventName>\(name: N, props: events\.EventProps<N>\): boolean \{\n)/,`$1  if (name === 'account_sign_in_result' || name === ('account_program_result' as never)) ${log('counts.log',"JSON.stringify([name, props])")}\n`))
for(const f of execFileSync('git',['grep','-l','shell.openExternal(','--','src/main'],{encoding:'utf8'}).trim().split('\n').filter(f=>!/test/.test(f)))edit(f,s=>s.replaceAll('shell.openExternal(',`(async (u: string) => { ${log('opened.log','u')} })(`))
edit('src/main/codex-accounts/service.ts',s=>s.replace('      attempt.setCancel(null)\n      this.setPendingLoginUrl(null)\n','      attempt.setCancel(null)\n      this.setPendingLoginUrl(null)\n      if (process.env.QA_SAVE_MS) await new Promise((r) => setTimeout(r, Number(process.env.QA_SAVE_MS)))\n'))
