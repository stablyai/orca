"""A slow network: a TCP relay with a one-way delay, a byte rate, a file that stops all traffic while it exists, and one that makes it fast."""
import asyncio, os, sys, time
listen, target, delay_ms, rate, stall = int(sys.argv[1]), int(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]

async def pump(reader, writer):
    queue = asyncio.Queue(maxsize=64)
    async def send():
        free_at = 0.0
        while True:
            due, data = await queue.get()
            if not os.path.exists(stall + '.fast'):
                await asyncio.sleep(max(0, due - time.monotonic()))
            while os.path.exists(stall):
                await asyncio.sleep(0.2)
            if rate and not os.path.exists(stall + '.fast'):
                free_at = max(free_at, time.monotonic()) + len(data) / rate
                await asyncio.sleep(max(0, free_at - time.monotonic()))
            if not data:
                writer.close()
                return
            writer.write(data)
            await writer.drain()
    task = asyncio.create_task(send())
    while True:
        data = await reader.read(16384)
        await queue.put((time.monotonic() + delay_ms / 1000, data))
        if not data:
            return await task

async def handle(reader, writer):
    up_reader, up_writer = await asyncio.open_connection('127.0.0.1', target)
    await asyncio.gather(pump(reader, up_writer), pump(up_reader, writer), return_exceptions=True)

async def main():
    async with await asyncio.start_server(handle, '127.0.0.1', listen, limit=65536) as server:
        await server.serve_forever()
asyncio.run(main())
