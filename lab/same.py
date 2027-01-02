import re,sys
f=[{(m,l) for m,l in re.findall(r'^F (\d+) (.*)$',open(p).read(),re.M)} for p in sys.argv[1:]]
def named(p):
  mods=dict(re.findall(r'^M (\d+) (.*)$',open(p).read(),re.M)); return {(mods[m],l) for m,l in re.findall(r'^F (\d+) (.*)$',open(p).read(),re.M)}
a,b=map(named,sys.argv[1:3]); d=len(a^b); print(f'{len(a)} and {len(b)} functions, {d} not in both ({100*d/len(a|b):.2f} %)')
sys.exit(min(len(a),len(b))<5500 or d>.01*len(a|b))
