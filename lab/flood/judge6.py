# judge.py <out>: limit 7 as written in set6-limits.txt, on median and on worst case
import json,sys,collections
r=collections.defaultdict(lambda:collections.defaultdict(list)); bad=[]
for l in open(sys.argv[1]):
    d=json.loads(l)
    if 'fail' in d: print('RUN FAILED',d); continue
    r[(d['scen'],d['rate'],d['delay'],d['rt'])][d['name']].append(d)
med=lambda s:sorted(s)[len(s)//2]; clear=lambda a,b,m:a-b>m and a>1.15*b
print('row | n | stale med ours/main | worst | pictures med | worst | last line med | worst | live MB | cpu ms | verdict')
for k,v in r.items():
    a,b=v['finalg'],v['mainfg']; o=lambda x,f:[d[f] for d in x]; why=[]; sc,rate,dl,rt=k
    for n,f in (('median',med),('worst',max)):
        if clear(f(o(a,'staleMs')),f(o(b,'staleMs')),100): why.append('7a '+n)
        if clear(f(o(a,'pictures')),f(o(b,'pictures')),2) and not (sc=='reveal' and rate==6 and dl==300): why.append('7b '+n)
    if any(not d['right'] or d['gapsLeft'] for d in a): why.append('7c wrong end text or gap')
    if any(d['pictures']==0 for d in a) and all(d['pictures'] for d in b): why.append('7d no picture')
    s,t=o(a,'firstMs'),o(b,'firstMs'); notes=[]
    lim={1000:1500 if rate>=15 else 1250,300:550,50:300}[dl]
    over=(sum(x>lim for x in s),sum(x>lim for x in t))
    if any(over): notes.append(f'OVER {lim}: ours {over[0]}, main {over[1]}')
    if sc=='visible':
        if clear(med(s),med(t),100): why.append('last line median')
    else:
        exc=dl==1000 and rate<=6; L=notes if exc else why; p='LATER: ' if exc else ''
        if med(s)-med(t)>dl/4: L.append(p+f'last line median +{med(s)-med(t)}')
        if max(s)-max(t)>dl/2: L.append(p+f'last line worst +{max(s)-max(t)}')
    NEVER=10**6; c,m=([NEVER if x is None else x for x in o(z,'completeMs')] for z in (a,b)); show=lambda x:'never' if x==NEVER else x
    if sc=='reveal' and dl==1000 and rate<=6:
        if med(c)-med(m)>100: why.append(f'complete median +{med(c)-med(m)}')
        if max(c)-max(m)>250: why.append(f'complete worst +{max(c)-max(m)}')
        if NEVER in c: why.append('ours never complete')
    notes.append(f'COMPLETE med {show(med(c))} / {show(med(m))} worst {show(max(c))} / {show(max(m))} never {c.count(NEVER)} / {m.count(NEVER)}')
    # one run is outside when it is more than the margin above main's median
    out=lambda x:(sum(clear(d['staleMs'],med(o(b,'staleMs')),100) for d in x),sum(clear(d['pictures'],med(o(b,'pictures')),2) for d in x),sum(d['firstMs']-med(t)>dl/2 for d in x) if sc=='reveal' else 0)
    if len(a)>5: notes.append(f'runs outside (stale, pictures, last line): ours {out(a)}, main {out(b)}')
    print(*k,'|',len(a),len(b),'|',med(o(a,'staleMs')),'/',med(o(b,'staleMs')),'|',max(o(a,'staleMs')),'/',max(o(b,'staleMs')),'|',med(o(a,'pictures')),'/',med(o(b,'pictures')),'|',max(o(a,'pictures')),'/',max(o(b,'pictures')),'|',med(s),'/',med(t),'|',max(s),'/',max(t),'|',med(o(a,'liveMB')),'/',med(o(b,'liveMB')),'|',med(o(a,'cpu')),'/',med(o(b,'cpu')),'|',' ; '.join(why) or 'ok','|',' ; '.join(notes))
    if any(not d['right'] for d in b): print('   main: wrong end text in',sum(not d['right'] for d in b))
    bad+=[k] if why else []
print('ROWS OUTSIDE',len(bad),bad)
