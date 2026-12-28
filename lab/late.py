"""Lab only: the server gets the terminal daemon's output 40 ms after it came, in order and without slowing the daemon. late.py <checkout>"""
import sys
f = sys.argv[1] + '/src/main/daemon/transport/framing/daemon-stream-ingest-turn-bound.ts'
s = open(f).read()
def put(a, b):
    global s
    assert s.count(a) == 1, a
    s = s.replace(a, b)
put("""    consume(chunk)
    consumedBytes += chunk.length
    releaseDrainWaiters()
  }
""", """    lateBytes += chunk.length
    late.push(chunk)
    setTimeout(() => {
      const next = late.shift()!
      lateBytes -= next.length
      if (detached) {
        return
      }
      consume(next)
      consumedBytes += next.length
      releaseDrainWaiters()
    }, 40)
  }
""")
put("  let consumedBytes = 0\n", "  let consumedBytes = 0\n  let lateBytes = 0\n  const late: Buffer[] = []\n")
put("socket.destroyed || socket.readableLength === 0", "socket.destroyed || socket.readableLength + lateBytes === 0")
put("consumedBytes + socket.readableLength,", "consumedBytes + lateBytes + socket.readableLength,")
open(f, 'w').write(s)
print('output arrives 40 ms late')
