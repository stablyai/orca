// Reserve the original streams for bounded JSON frames. The script has no interactive stdin.
export const pythonBridge = String.raw`
import bdb, json, os, sys, types, tokenize

source = sys.argv[1]
lines = json.loads(sys.argv[2])
sys.argv = [source] + sys.argv[3:]
sys.path.insert(0, os.path.dirname(source))
channel = os.fdopen(os.dup(1), 'w', encoding='utf-8')
control = sys.stdin
sys.stdin = open(os.devnull)
os.dup2(2, 1)
sys.stdout = sys.stderr

def summary(value):
    if type(value) in (bool, int, float, type(None)):
        return repr(value)[:240] if type(value) != int or value.bit_length() < 512 else '<int>'
    if type(value) in (str, bytes):
        return repr(value[:160])[:240]
    return '<' + type(value).__name__[:100] + '>'

class Driver(bdb.Bdb):
    def user_line(self, frame):
        stack = []
        current = frame
        while current and current is not self.botframe and len(stack) < 32:
            code = current.f_code
            stack.append(dict(file=code.co_filename[:4096], name=code.co_name[:200], line=current.f_lineno))
            current = current.f_back
        variables = []
        for k, v in frame.f_locals.items():
            if type(k) is str and not k.startswith('__'):
                variables.append(k[:100] + ' = ' + summary(v))
                if len(variables) >= 80:
                    break
        print(json.dumps(dict(stack=stack, variables=variables)), file=channel, flush=True)
        action = control.readline().strip()
        if action == 'continue': self.set_continue()
        elif action == 'next': self.set_next(frame)
        elif action == 'in': self.set_step()
        elif action == 'out': self.set_return(frame)
        else: self.set_quit()

driver = Driver()
for line in lines:
    error = driver.set_break(source, line)
    if error: print(error, file=sys.stderr)
module = types.ModuleType('__main__')
module.__file__ = source
sys.modules['__main__'] = module
with tokenize.open(source) as script:
    driver.run(compile(script.read(), source, 'exec'), module.__dict__)
`
