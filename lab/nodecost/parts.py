# LAB ONLY. parts.py <arm>   in a checkout: sets src/packages/xterm to main (base), the PR (fix) or main plus one part of the PR.
import re, subprocess, sys
BASE, FIX, X = '936d16c9b179710a104ad5d117e773a95efef05b', '028ed5d535217ecd02554746c7445efb9042270c', 'src/packages/xterm/'
arm = sys.argv[1]
sel = arm.split('+')
git = lambda *a: subprocess.run(('git',) + a, check=True, capture_output=True, encoding='utf-8').stdout
S = X + 'src/common/'
PARTS = {
    'lines': [S + 'buffer/BufferLine.ts', S + 'buffer/Buffer.ts', S + 'services/BufferService.ts', S + 'fast/LineCells.ts', S + 'fast/FastPath.ts'],
    'options': [S + 'services/OptionsService.ts', S + 'CoreTerminal.ts', X + 'src/headless/public/Terminal.ts'],
    'lazy': [S + 'Lifecycle.ts'],
    'parser': [S + 'parser/' + f for f in ('ApcParser.ts', 'DcsParser.ts', 'EscapeSequenceParser.ts', 'OscParser.ts', 'Params.ts')],
}
MIXED = {
    S + 'fast/GroundRun.ts': lambda t: 'lines' if '_flags' in t else 'parser',
    S + 'InputHandler.ts': lambda t: 'lazy' if 'EMPTY_PARSE_BUFFER' in t else 'parser',
    X + 'scripts/typed-source.mjs': lambda t: 'options' if 'stripServiceDecorators' in t else 'lines',
}
STATIC = re.compile(r"  if \(file === 'src/common/services/OptionsService\.ts'\) \{\n.*?\n  \}\n", re.S)
FASTPATH = re.compile(r"  if \(file === 'src/common/fast/FastPath\.ts'\) \{\n.*?\n  \}\n", re.S)


def hunks(file):
    out = []
    for h in re.split(r'^(?=@@ )', git('diff', '-U0', BASE, FIX, '--', file), flags=re.M)[1:]:
        head, body = h.split('\n', 1)
        a, n = re.match(r'@@ -(\d+)(?:,(\d+))?', head).groups()
        n = 1 if n is None else int(n)
        new = [l[1:] for l in body.splitlines() if l.startswith('+')]
        out.append((int(a) - (n > 0), n, new, body))
    return out


def mixed(file, part):
    lines = git('show', f'{BASE}:{file}').split('\n')
    for a, n, new, body in reversed(hunks(file)):
        text = '\n'.join(new) + '\n'
        both = bool(STATIC.search(text) and FASTPATH.search(text))
        if both:
            text = (text if 'lines' in part and 'options' in part else STATIC.sub('', text) if 'lines' in part else FASTPATH.sub('', text) if 'options' in part else '')
            if text:
                lines[a:a + n] = text[:-1].split('\n')
        elif MIXED[file](body) in part:
            lines[a:a + n] = new
    return '\n'.join(lines)


changed = [f for f in git('diff', '--name-only', BASE, FIX, '--', X).split()]
assert sorted(changed) == sorted(sum(PARTS.values(), []) + list(MIXED)), changed
for f in changed:
    if arm in ('base', 'fix'):
        text = git('show', f'{BASE if arm == "base" else FIX}:{f}')
    elif f in MIXED:
        text = mixed(f, sel)
    else:
        text = git('show', f'{FIX if any(f in PARTS[a] for a in sel) else BASE}:{f}')
    open(f, 'w', newline='\n', encoding='utf-8').write(text)
print(arm, subprocess.run(['git', 'diff', '--shortstat', BASE, '--', X], capture_output=True, text=True).stdout.strip())
