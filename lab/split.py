"""split.py PID EXE: mapping count and kernel memory of one process"""
import re,sys
p,e=sys.argv[1:]; m=open(f'/proc/{p}/maps').read().splitlines(); s=dict(re.findall(r'^(\w+):\s+(\d+)',open(f'/proc/{p}/status').read(),re.M)); print({'maps':len(m),'of program':sum(l.endswith(e) for l in m),'VmPTE kB':int(s['VmPTE']),'RssFile':int(s['RssFile'])})
