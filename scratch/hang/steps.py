# Who and app version, action, server afterwards. B: built-in ssh. S: system ssh.
STEPS = {
    'builtin-first': [('B1', 'connect', 'node1'), ('B1', 'connect', 'bun1'), ('S1', 'connect', 'bun1'), ('S1', 'connect', 'bun1'), ('B1', 'connect', 'bun1'), ('S1', 'connect', 'bun1'),
                      ('S2', 'connect', 'node2'), ('B1', 'connect', 'node2'), ('S2', 'connect', 'node2'), ('B2', 'connect', 'node2'), ('S2', 'connect', 'node2'), ('S2', 'update-with-copy', 'node2'),
                      ('B2', 'connect', 'bun2'), ('S2', 'connect', 'bun2'), ('B2', 'connect', 'bun2'), ('S2', 'connect', 'bun2'), ('S2', 'update-with-copy', 'bun2'), ('B2', 'connect', 'bun2')],
    'system-first': [('S1', 'connect', 'node1'), ('S1', 'connect', 'node1'), ('B1', 'connect', 'node1'), ('S1', 'connect', 'node1'), ('S1', 'update-with-copy', 'node1'), ('B1', 'connect', 'bun1'), ('S1', 'connect', 'bun1'),
                     ('B2', 'connect', 'node2'), ('S1', 'connect', 'node2'), ('B2', 'connect', 'bun2'), ('S1', 'connect', 'bun2'), ('S2', 'connect', 'bun2'), ('B2', 'connect', 'bun2'), ('S2', 'connect', 'bun2'),
                     ('S2', 'update-with-copy', 'bun2'), ('B2', 'connect', 'bun2')],
}
