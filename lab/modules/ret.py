exec(open(__import__('os').path.expanduser('~/.cache/bun-arm/modules/an.py')).read().split("def grp")[0])
F={ # name: regex on path segments / filename words
'codex':r'codex','claude':r'claude|openclaude','antigravity':r'antigravity|agy','opencode/opencode2':r'opencode2?','pi/omp':r'(?<![a-z])(pi|omp)(?![a-z])','muse':r'muse|msp','zcode':r'zcode','hermes':r'hermes','grok':r'grok','cursor agent':r'src/(main|shared)/cursor|cursor-(accounts|agent|hook)','gemini':r'gemini','copilot':r'copilot','droid':r'droid','kimi':r'kimi','devin':r'devin','amp':r'(?<![a-z])amp(?![a-z])','kiro':r'kiro','goose':r'goose','cline':r'cline','qwen/qoder/kilo/mimo/minimax/codebuddy/auggie/deepseek/command-code':r'qwen|qoder|kilo|mimo|minimax|codebuddy|auggie|deepseek|command-code|jcode','dsh':r'(?<![a-z])dsh(?![a-z])',
'ACP agents':r'(?<![a-z])acp(?![a-z])',
'bots':r'(?<![a-z])bots?(?![a-z])','telegram':r'telegram','slack':r'slack','lark':r'lark|feishu','discord':r'discord','google':r'src/(main|shared)/google','composio':r'composio','connector-cloud + connectors':r'connectors?(?![a-z])','webhooks':r'webhooks?','automations':r'automations?(?![a-z])','orchestration':r'orchestration',
'emulator (phones)':r'emulator','browser':r'src/(main|shared)/(browser|browser-passwords)|chromium|/browser/','computer use':r'computer','speech':r'speech|dictation','external conversations':r'external-conversations','ai-vault (session history)':r'ai-vault','github':r'github|(?<![a-z])gh(?![a-z])','gitlab':r'gitlab','linear/jira/gitea/bitbucket/azure':r'(?<![a-z])linear(?![a-z])|jira|gitea|bitbucket|azure',
'WSL':r'(?<![a-z])wsl2?(?![a-z])','ssh + managed server install':r'(?<![a-z])ssh(?![a-z])|managed-server','managed server install':r'managed-server','windows only':r'(?<![a-z])windows(?![a-z])|win32','macos only':r'(?<![a-z])(macos|darwin)(?![a-z])','plugins':r'plugins?(?![a-z])','mcp servers':r'(?<![a-z])mcp(?![a-z])','skills':r'skills?(?![a-z])','artifacts':r'artifacts?/','agent CLI update':r'agent-cli-update','rate limits + usage':r'rate-limits?|usage','mobile (phones, relay, e2ee)':r'(?<![a-z])(mobile|phone|e2ee)(?![a-z])','workspace layout':r'workspace-layout','structured chat':r'native-chat|agent-session|structured','feature education':r'feature-education','ports':r'(?<![a-z])ports(?![a-z])','themes':r'themes?(?![a-z])','keybindings':r'keybindings','migrations':r'migrat','npm yaml':r'node_modules/yaml/','npm undici':r'node_modules/undici/','npm ws':r'node_modules/ws/','npm diff':r'node_modules/diff/','npm jsonc-parser':r'node_modules/jsonc-parser/','npm semver':r'node_modules/semver/','npm stream-json':r'node_modules/stream-json/',
'zod':r'node_modules/zod/'}
adj={k:[i['path'] for i in inp[k]['imports'] if i.get('path') in eager] for k in eager|{'src/main/orcad/main.ts'}}
roots={'src/main/orcad/main.ts'}|{l[0] for l in L if l[2] is None and l[0] in eager}
def reach(rm):
  st=[r for r in roots if r not in rm]; s=set(st)
  while st:
    for j in adj.get(st.pop(),()):
      if j not in s and j not in rm: s.add(j); st.append(j)
  return s
allr=reach(set()); print('eager',len(eager),'reached',len(allr&eager),'roots',len(roots))
rows=[]
def app(k): return 'node_modules/' not in k
res={}
for n,rx in F.items():
  r=re.compile(rx); nm=n.startswith('npm')or n=='zod'
  own={k for k in eager if (nm or app(k)) and r.search(k)}
  gone=(allr-reach(own))&eager|own; res[n]=(own,gone)
  lz=sum(size[k] for k in keys-eager if (nm or app(k)) and r.search(k))
  rows.append((sum(size[k] for k in gone),n,len(own),sum(size[k] for k in own),len(gone),sum(ran[k][4] for k in gone),lz))
rows.sort(reverse=True)
print('%-70s %6s %7s %7s %8s %6s %7s'%('feature','files','ownKB','+files','totalKB','ms','lazyKB'))
for t,n,a,b,c,ms,lz in rows: print('%-70s %6d %7.0f %7d %8.0f %6.1f %7.0f'%(n,a,b/1e3,c-a,t/1e3,ms,lz/1e3))
